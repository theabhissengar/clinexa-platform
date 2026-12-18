import { Module, OnModuleInit, forwardRef } from '@nestjs/common';

import {
  OrderStatus,
  OrderType,
  Prisma,
  SubscriptionStatus,
} from '../../../generated/prisma';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ClinicalModule } from '../clinical/clinical.module';
import { ClinicalOutcomesService } from '../clinical/clinical-outcomes.service';
import { CheckoutService } from '../orders/checkout.service';
import { OrdersModule } from '../orders/orders.module';
import { OrdersService } from '../orders/orders.service';
import { PaymentsModule } from '../payments/payments.module';
import { PaymentsService } from '../payments/payments.service';
import { PromotionsModule } from '../promotions/promotions.module';
import { CouponsService } from '../promotions/coupons.service';
import { shouldSkipOpenOrderCancel } from './open-order-cancel.policy';
import { RenewalAddressResolver } from './renewal-address.resolver';
import type {
  CancelOpenOrdersRequest,
  InitialOrderRequest,
} from './subscription.types';
import { SubscriptionsModule } from './subscriptions.module';
import { SubscriptionsRenewalProcessor } from './subscriptions-renewal.processor';
import { SubscriptionsService } from './subscriptions.service';

/**
 * Composition root: wires Subscriptions ↔ Orders ↔ Payments ↔ Clinical hooks
 * without circular Nest imports inside domain service constructors.
 */
@Module({
  imports: [
    forwardRef(() => SubscriptionsModule),
    forwardRef(() => OrdersModule),
    forwardRef(() => PaymentsModule),
    forwardRef(() => PromotionsModule),
    ClinicalModule,
  ],
})
export class CommerceIntegrationModule implements OnModuleInit {
  constructor(
    private readonly payments: PaymentsService,
    private readonly orders: OrdersService,
    private readonly checkout: CheckoutService,
    private readonly subscriptions: SubscriptionsService,
    private readonly processor: SubscriptionsRenewalProcessor,
    private readonly addresses: RenewalAddressResolver,
    private readonly clinical: ClinicalOutcomesService,
    private readonly prisma: PrismaService,
    private readonly coupons: CouponsService,
  ) {}

  onModuleInit(): void {
    this.checkout.setEnsureSubscriptionHook(async (input) =>
      this.subscriptions.ensurePendingSetupForInitialOrder({
        orderId: input.orderId,
        patientUserId: input.patientUserId,
        planId: input.planId,
        actorUserId: input.actorUserId ?? null,
        source: input.source,
        context: 'system',
      }),
    );

    this.subscriptions.setSideEffectHooks({
      onPreflightInitialOrderAddresses: async (patientUserId) => {
        await this.addresses.resolveFromPatientUser(patientUserId);
      },
      onRequestInitialOrder: async (request, tx) =>
        this.createInitialOrder(request, tx),
      onLinkOrderToSubscription: async (orderId, subscriptionId, tx) =>
        this.orders.linkOrderToSubscription(orderId, subscriptionId, tx),
      onRequestRenewalOrder: async (request) => {
        const addrs = await this.addresses.resolve(
          request.subscriptionId,
          request.patientUserId,
        );
        const sub = await this.prisma.subscription.findUnique({
          where: { id: request.subscriptionId },
        });
        const order = await this.orders.createOrderFromSnapshots({
          patientUserId: request.patientUserId,
          subscriptionId: request.subscriptionId,
          orderType: OrderType.SUBSCRIPTION_RENEWAL,
          lines: request.lines,
          shippingAddress: addrs.shipping,
          billingAddress: addrs.billing,
          customer: sub
            ? {
                firstName: sub.customerFirstName,
                lastName: sub.customerLastName,
                email: sub.customerEmail,
                phone: sub.customerPhone,
              }
            : undefined,
          initialStatus: OrderStatus.PAYMENT_PENDING,
          idempotencyKey: `renewal:${request.subscriptionId}:${request.billingPeriodKey}`,
          source: 'system',
        });
        return order.id;
      },
      onSubscriptionCancelled: async (request) =>
        this.cancelOpenOrders(request),
      onPayment: async (event, subscriptionId, providerSubscriptionRef) => {
        if (event === 'cancel_provider_recurring') {
          await this.payments.cancelProviderRecurring(
            subscriptionId,
            providerSubscriptionRef,
          );
        }
      },
    });

    this.orders.setSideEffectHooks({
      onPayment: async (event, orderId) => {
        await this.payments.handleOrderPaymentHook(event, orderId);
        // P14g: composition root owns subscription decline reaction (once).
        // Payments executes void/refund only — does not call clinical handlers.
        if (
          event === 'void_or_refund_required' ||
          event === 'void_authorization_only'
        ) {
          const order = await this.prisma.order.findUnique({
            where: { id: orderId },
          });
          if (
            order?.subscriptionId &&
            order.status === OrderStatus.CLINICAL_DECLINED
          ) {
            await this.processor.onClinicalDecline({
              orderId,
              subscriptionId: order.subscriptionId,
            });
          }
        }
      },
      onEnteredClinicalReview: async (orderId) => {
        await this.clinical.ensureOpaqueConsultationRef(orderId);
      },
      onStatusTransition: async (ctx) => {
        // Strict isolation: ONLY SUBSCRIPTION_INITIAL drives initial Subscription
        // lifecycle sync. ONE_TIME and SUBSCRIPTION_RENEWAL never invoke this path.
        if (
          ctx.orderType !== OrderType.SUBSCRIPTION_INITIAL ||
          !ctx.subscriptionId
        ) {
          return;
        }
        if (ctx.toStatus === OrderStatus.AWAITING_CLINICAL_REVIEW) {
          const sub = await this.prisma.subscription.findUnique({
            where: { id: ctx.subscriptionId },
          });
          if (sub?.status === SubscriptionStatus.PENDING_SETUP) {
            await this.subscriptions.pauseFromParentOrder({
              subscriptionId: ctx.subscriptionId,
              source: 'system',
              reason: 'Parent order entered medical review',
            });
          }
          return;
        }
        if (ctx.toStatus === OrderStatus.AWAITING_FULFILLMENT) {
          await this.subscriptions.activateFromParentOrder({
            subscriptionId: ctx.subscriptionId,
            source: 'system',
            reason: 'Parent order entered processing',
          });
          return;
        }
        if (ctx.toStatus === OrderStatus.CANCELLED) {
          const sub = await this.prisma.subscription.findUnique({
            where: { id: ctx.subscriptionId },
          });
          if (
            sub &&
            sub.status !== SubscriptionStatus.CANCELLED &&
            sub.status !== SubscriptionStatus.EXPIRED &&
            sub.status !== SubscriptionStatus.COMPLETED &&
            sub.status !== SubscriptionStatus.MIGRATED
          ) {
            await this.subscriptions.cancel({
              subscriptionId: ctx.subscriptionId,
              source: 'system',
              reason: 'Parent initial order cancelled',
            });
          }
          return;
        }
        if (ctx.toStatus === OrderStatus.FAILED) {
          const sub = await this.prisma.subscription.findUnique({
            where: { id: ctx.subscriptionId },
          });
          // Close never-activated initial Subscription cleanly on Failed closure;
          // never cancel an already-ACTIVE or terminal Subscription.
          if (
            sub &&
            (sub.status === SubscriptionStatus.PENDING_SETUP ||
              (sub.status === SubscriptionStatus.PAUSED &&
                sub.cycleNumber === 0))
          ) {
            await this.subscriptions.cancel({
              subscriptionId: ctx.subscriptionId,
              source: 'system',
              reason: 'Parent initial order failed before activation',
            });
          }
        }
      },
      // Inventory mutations are in-txn via OrderInventoryOrchestrator (P13e).
    });

    this.payments.setOutcomeHandlers({
      onOrderPaymentRefs: async (input) => {
        await this.orders.recordPaymentRefs(input);
      },
      onSubscriptionPaymentSnapshot: async (input) => {
        // Guard against historical cycle refunds overwriting a newer Subscription.latestPaymentId.
        const currentSub = await this.prisma.subscription.findUnique({
          where: { id: input.subscriptionId },
          select: { latestPaymentId: true },
        });
        if (
          input.paymentStatusSummary === 'refunded' &&
          currentSub?.latestPaymentId &&
          currentSub.latestPaymentId !== input.paymentId
        ) {
          return;
        }
        await this.subscriptions.recordPaymentSnapshot({
          subscriptionId: input.subscriptionId,
          paymentStatusSummary: input.paymentStatusSummary,
          latestPaymentId: input.paymentId,
          source: 'payment',
        });
      },
      onRenewalCaptureSucceeded: async (input) => {
        if (!input.subscriptionId) {
          return;
        }
        const attempt = await this.prisma.subscriptionRenewalAttempt.findFirst({
          where: {
            subscriptionId: input.subscriptionId,
            orderId: input.orderId,
          },
        });
        if (!attempt) {
          return;
        }
        await this.processor.completeRenewalOnCapture({
          subscriptionId: input.subscriptionId,
          billingPeriodKey: attempt.billingPeriodKey,
          paymentId: input.paymentId,
          orderId: input.orderId,
          source: 'payment',
        });
      },
      onRenewalAuthorizationFailed: async (input) => {
        await this.processor.onRenewalAuthorizationFailed(input);
      },
      onPaymentCaptured: async (input) => {
        if (!input.orderId) {
          return;
        }
        const result = await this.coupons.recordRedemption({
          orderId: input.orderId,
          paymentId: input.paymentId,
        });
        if (result.outcome === 'limit_exceeded') {
          await this.orders.recordCouponRedemptionFailure({
            orderId: result.orderId,
            couponId: result.couponId,
            paymentId: result.paymentId,
            errorCode: result.errorCode,
          });
        }

        // Webhook / Reconcile auto-advance & Sub-case D1/D2 crash recovery:
        // Never runs synchronously during capturePayment (avoids re-entrant ORD_CONFLICT),
        // never touches SUBSCRIPTION_RENEWAL (owned by SubscriptionsRenewalProcessor),
        // and never bypasses Medical Review (AWAITING_CLINICAL_REVIEW).
        if (input.trigger === 'webhook' || input.trigger === 'reconcile') {
          const order = await this.prisma.order.findUnique({
            where: { id: input.orderId },
            select: {
              id: true,
              status: true,
              orderType: true,
              isRxOrder: true,
              totalCents: true,
              deletedAt: true,
            },
          });
          if (
            !order ||
            order.deletedAt != null ||
            order.orderType === OrderType.SUBSCRIPTION_RENEWAL
          ) {
            return;
          }
          const eligibleForProcessing =
            (!order.isRxOrder &&
              order.status === OrderStatus.PAYMENT_PENDING) ||
            order.status === OrderStatus.CLINICAL_APPROVED;
          if (!eligibleForProcessing) {
            return;
          }
          const summary = await this.payments.getOrderPaymentSummary(order.id);
          if (summary.totalCapturedCents < order.totalCents) {
            return;
          }
          try {
            await this.orders.transitionOrder({
              orderId: order.id,
              toStatus: OrderStatus.AWAITING_FULFILLMENT,
              expectedStatus: order.status,
              source: 'payment',
              reason: `payment_captured_${input.trigger}`,
            });
          } catch {
            // Concurrent transition already moved the order — safe idempotent no-op.
          }
        }
      },
      onRefundSucceeded: async (input) => {
        if (!input.orderId) {
          return;
        }
        await this.orders.recordRefundedTotal({
          orderId: input.orderId,
          refundedTotalCents: input.refundedTotalCents,
          paymentId: input.paymentId,
          refundId: input.refundId,
          allCapturedFullyRefunded: input.allCapturedFullyRefunded,
          paymentStatusSummary: input.paymentStatusSummary,
        });
      },
      // P14g: do not wire onClinicalDeclineHold — composition root owns decline.
    });
  }

  /** Pending-Payment-first: SUBSCRIPTION_INITIAL in PAYMENT_PENDING from snapshotted lines. */
  private async createInitialOrder(
    request: InitialOrderRequest,
    tx?: Prisma.TransactionClient,
  ): Promise<string | null> {
    const addrs = request.subscriptionId
      ? await this.addresses.resolve(
          request.subscriptionId,
          request.patientUserId,
        )
      : await this.addresses.resolveFromPatientUser(request.patientUserId);
    const order = await this.orders.createOrderFromSnapshots(
      {
        patientUserId: request.patientUserId,
        subscriptionId: request.subscriptionId ?? null,
        orderType: OrderType.SUBSCRIPTION_INITIAL,
        lines: request.lines,
        shippingAddress: addrs.shipping,
        billingAddress: addrs.billing,
        customer: request.customer,
        initialStatus: OrderStatus.PAYMENT_PENDING,
        idempotencyKey:
          request.idempotencyKey ??
          `initial:${request.subscriptionId ?? request.patientUserId}`,
        actorUserId: request.actorUserId ?? null,
        source: request.source,
      },
      tx,
    );
    return order.id;
  }

  /**
   * P3-SUB-002: cancel DRAFT / PAYMENT_PENDING INITIAL|RENEWAL orders.
   * Skip PAYMENT_PENDING when latest payment is CAPTURED / REFUND_PENDING / REFUNDED
   * (P14f: do not auto-refund captured payments).
   * Order transition failures are recorded and skipped — subscription cancel stands.
   */
  private async cancelOpenOrders(
    request: CancelOpenOrdersRequest,
  ): Promise<void> {
    const candidates = await this.prisma.order.findMany({
      where: {
        subscriptionId: request.subscriptionId,
        deletedAt: null,
        orderType: {
          in: [OrderType.SUBSCRIPTION_INITIAL, OrderType.SUBSCRIPTION_RENEWAL],
        },
        status: {
          in: [OrderStatus.DRAFT, OrderStatus.PAYMENT_PENDING],
        },
      },
      select: { id: true, status: true },
    });

    const cancelledIds: string[] = [];
    const skippedIds: string[] = [];
    const failedIds: string[] = [];

    for (const order of candidates) {
      if (order.status === OrderStatus.PAYMENT_PENDING) {
        if (typeof this.payments.getOrderPaymentSummary === 'function') {
          const summary = await this.payments.getOrderPaymentSummary(order.id);
          if (
            summary.hasCapturedFunds ||
            summary.hasPendingRefund ||
            summary.hasAmbiguousCapture
          ) {
            skippedIds.push(order.id);
            continue;
          }
        } else {
          const lifecycle =
            await this.payments.getLatestPaymentLifecycleForOrder(order.id);
          if (shouldSkipOpenOrderCancel(order.status, lifecycle)) {
            skippedIds.push(order.id);
            continue;
          }
        }
      }

      try {
        await this.orders.transitionOrder({
          orderId: order.id,
          toStatus: OrderStatus.CANCELLED,
          actorUserId: request.actorUserId ?? null,
          source: request.source,
          reason: 'Subscription cancelled',
        });
        cancelledIds.push(order.id);
      } catch {
        failedIds.push(order.id);
      }
    }

    if (
      cancelledIds.length > 0 ||
      skippedIds.length > 0 ||
      failedIds.length > 0
    ) {
      await this.prisma.subscriptionActivity.create({
        data: {
          subscriptionId: request.subscriptionId,
          actorUserId: request.actorUserId ?? null,
          kind: 'open_orders_cancelled_on_sub_cancel',
          summary: `Cancelled ${cancelledIds.length} open order(s); skipped ${skippedIds.length} captured/refund payment order(s); failed ${failedIds.length}`,
          metadata: {
            cancelledOrderIds: cancelledIds,
            skippedOrderIds: skippedIds,
            failedOrderIds: failedIds,
            source: request.source,
          },
        },
      });
    }
  }
}

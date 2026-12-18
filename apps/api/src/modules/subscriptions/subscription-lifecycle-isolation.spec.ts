import { BadRequestException } from '@nestjs/common';
import {
  OrderStatus,
  OrderType,
  Prisma,
  ProductType,
  SubscriptionBillingInterval,
  SubscriptionPlanStatus,
  SubscriptionStatus,
  UserStatus,
} from '../../../generated/prisma';

import { CommerceIntegrationModule } from './commerce-integration.module';
import { SubscriptionEditPolicyService } from './subscription-edit-policy.service';
import { SubscriptionsLifecycleService } from './subscriptions-lifecycle.service';
import { SubscriptionsRenewalService } from './subscriptions-renewal.service';
import { SubscriptionsScheduleService } from './subscriptions-schedule.service';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsSnapshotService } from './subscriptions-snapshot.service';

describe('Subscription Idempotent Creation, Order->Subscription Isolation & Refund Policy', () => {
  describe('SubscriptionsService.ensurePendingSetupForInitialOrder', () => {
    function buildMocks(
      orderRow: Record<string, unknown>,
      existingSub: Record<string, unknown> | null = null,
    ) {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: orderRow.id }]),
        order: {
          findUnique: jest.fn().mockResolvedValue(orderRow),
        },
        subscription: {
          findFirst: jest.fn().mockResolvedValue(existingSub),
          findUnique: jest.fn().mockResolvedValue(existingSub),
          create: jest.fn().mockResolvedValue({
            id: 'sub-new',
            subscriptionNumber: 'SUB-0001',
            status: SubscriptionStatus.PENDING_SETUP,
            initialOrderId: orderRow.id,
            latestOrderId: orderRow.id,
            items: [],
            plan: { id: 'plan-1' },
          }),
          count: jest.fn().mockResolvedValue(0),
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'user-1',
            email: 'p@test.com',
            firstName: 'Pat',
            lastName: 'Ent',
            phone: '555',
            status: UserStatus.ACTIVE,
            deletedAt: null,
          }),
        },
        subscriptionPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'plan-1',
            status: SubscriptionPlanStatus.PUBLISHED,
            deletedAt: null,
            billingInterval: SubscriptionBillingInterval.MONTH,
            intervalCount: 1,
            productBindings: [
              { productId: 'prod-1', variantId: 'var-1', quantity: 1 },
            ],
          }),
        },
        productVariant: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'var-1',
            productId: 'prod-1',
            sku: 'SKU-1',
            priceCents: 5000,
            salePriceCents: 4500,
            currency: 'USD',
            deletedAt: null,
            product: {
              id: 'prod-1',
              name: 'Monthly Plan Item',
              type: ProductType.SIMPLE_SUBSCRIPTION,
              isRxEligible: false,
              limitOneSubscription: false,
              deletedAt: null,
            },
          }),
        },
      };

      const prisma = {
        ...tx,
        $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) =>
          fn(tx),
        ),
      };

      const service = new SubscriptionsService(
        prisma as never,
        new SubscriptionsLifecycleService(),
        new SubscriptionEditPolicyService(),
        new SubscriptionsSnapshotService(),
        new SubscriptionsScheduleService(),
        new SubscriptionsRenewalService(prisma as never),
      );
      const onLinkOrderToSubscription = jest.fn().mockResolvedValue(undefined);
      service.setSideEffectHooks({ onLinkOrderToSubscription });

      return { service, prisma, tx, onLinkOrderToSubscription };
    }

    it('rejects DRAFT, FAILED, and CANCELLED initial orders', async () => {
      for (const badStatus of [
        OrderStatus.DRAFT,
        OrderStatus.FAILED,
        OrderStatus.CANCELLED,
      ]) {
        const { service } = buildMocks({
          id: 'ord-bad',
          patientUserId: 'user-1',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          status: badStatus,
          subscriptionId: null,
          deletedAt: null,
        });

        await expect(
          service.ensurePendingSetupForInitialOrder({
            orderId: 'ord-bad',
            patientUserId: 'user-1',
            planId: 'plan-1',
            source: 'checkout',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('returns existing Subscription idempotently without creating a duplicate on retry', async () => {
      const existing = {
        id: 'sub-existing',
        subscriptionNumber: 'SUB-0001',
        status: SubscriptionStatus.PENDING_SETUP,
        initialOrderId: 'ord-1',
      };
      const { service, tx, onLinkOrderToSubscription } = buildMocks(
        {
          id: 'ord-1',
          patientUserId: 'user-1',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          status: OrderStatus.PAYMENT_PENDING,
          subscriptionId: null,
          deletedAt: null,
        },
        existing,
      );

      const res = await service.ensurePendingSetupForInitialOrder({
        orderId: 'ord-1',
        patientUserId: 'user-1',
        planId: 'plan-1',
        source: 'checkout',
      });

      expect(res.id).toBe('sub-existing');
      expect(tx.subscription.create).not.toHaveBeenCalled();
      expect(onLinkOrderToSubscription).toHaveBeenCalledWith(
        'ord-1',
        'sub-existing',
        tx,
      );
    });

    it('recovers cleanly from P2002 unique violation by returning the winner Subscription', async () => {
      const winner = {
        id: 'sub-winner',
        subscriptionNumber: 'SUB-0002',
        status: SubscriptionStatus.PENDING_SETUP,
        initialOrderId: 'ord-race',
      };
      const { service, tx, prisma } = buildMocks(
        {
          id: 'ord-race',
          patientUserId: 'user-1',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          status: OrderStatus.PAYMENT_PENDING,
          subscriptionId: null,
          deletedAt: null,
        },
        null,
      );
      tx.subscription.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      prisma.subscription.findUnique = jest.fn().mockResolvedValue(winner);

      const res = await service.ensurePendingSetupForInitialOrder({
        orderId: 'ord-race',
        patientUserId: 'user-1',
        planId: 'plan-1',
        source: 'checkout',
      });

      expect(res.id).toBe('sub-winner');
    });
  });

  describe('CommerceIntegrationModule Order->Subscription sync & strict isolation', () => {
    function wireModule(
      orderRecord: Record<string, unknown>,
      subRecord: Record<string, unknown> | null,
    ) {
      let capturedHooks: {
        onStatusTransition?: (evt: {
          orderId: string;
          orderType: OrderType;
          subscriptionId: string | null;
          fromStatus: OrderStatus;
          toStatus: OrderStatus;
          actorUserId?: string;
          source: string;
        }) => Promise<void>;
      } = {};
      let capturedPaymentHooks: {
        onSubscriptionPaymentSnapshot?: (input: {
          subscriptionId: string;
          paymentId: string;
          paymentStatusSummary: string;
          orderId?: string | null;
        }) => Promise<void>;
      } = {};

      const orders = {
        setSideEffectHooks: jest.fn((hooks: typeof capturedHooks) => {
          capturedHooks = hooks;
        }),
      };
      const payments = {
        setOutcomeHandlers: jest.fn((hooks: typeof capturedPaymentHooks) => {
          capturedPaymentHooks = hooks;
        }),
      };
      const subscriptions = {
        setSideEffectHooks: jest.fn(),
        pauseFromParentOrder: jest.fn().mockResolvedValue({}),
        activateFromParentOrder: jest.fn().mockResolvedValue({}),
        cancel: jest.fn().mockResolvedValue({}),
        recordPaymentSnapshot: jest.fn().mockResolvedValue({}),
      };
      const checkout = { setEnsureSubscriptionHook: jest.fn() };
      const clinical = { setSideEffectHooks: jest.fn() };
      const prisma = {
        order: {
          findUnique: jest.fn().mockResolvedValue(orderRecord),
        },
        subscription: {
          findUnique: jest.fn().mockResolvedValue(subRecord),
        },
      };

      const mod = new CommerceIntegrationModule(
        payments as never,
        orders as never,
        checkout as never,
        subscriptions as never,
        {} as never,
        {} as never,
        clinical as never,
        prisma as never,
        {} as never,
      );
      mod.onModuleInit();

      return {
        subscriptions,
        prisma,
        emitOrderTransition: async (
          fromStatus: OrderStatus,
          toStatus: OrderStatus,
        ) => {
          await capturedHooks.onStatusTransition?.({
            orderId: String(orderRecord.id),
            orderType: orderRecord.orderType as OrderType,
            subscriptionId:
              (orderRecord.subscriptionId as string | null) ?? null,
            fromStatus,
            toStatus,
            actorUserId: 'staff-1',
            source: 'guardian',
          });
        },
        emitPaymentSnapshot: async (input: {
          subscriptionId: string;
          paymentId: string;
          paymentStatusSummary: string;
          orderId?: string | null;
        }) => {
          await capturedPaymentHooks.onSubscriptionPaymentSnapshot?.(input);
        },
      };
    }

    it('ONE_TIME and SUBSCRIPTION_RENEWAL transitions NEVER mutate Subscription status', async () => {
      for (const orderType of [
        OrderType.ONE_TIME,
        OrderType.SUBSCRIPTION_RENEWAL,
      ]) {
        const { subscriptions, emitOrderTransition } = wireModule(
          {
            id: 'ord-other',
            orderType,
            subscriptionId: 'sub-1',
          },
          {
            id: 'sub-1',
            status: SubscriptionStatus.ACTIVE,
            cycleNumber: 2,
          },
        );

        await emitOrderTransition(
          OrderStatus.AWAITING_FULFILLMENT,
          OrderStatus.CANCELLED,
        );
        await emitOrderTransition(
          OrderStatus.PAYMENT_PENDING,
          OrderStatus.FAILED,
        );
        await emitOrderTransition(OrderStatus.FULFILLED, OrderStatus.REFUNDED);

        expect(subscriptions.cancel).not.toHaveBeenCalled();
        expect(subscriptions.pauseFromParentOrder).not.toHaveBeenCalled();
        expect(subscriptions.activateFromParentOrder).not.toHaveBeenCalled();
      }
    });

    it('SUBSCRIPTION_INITIAL REFUNDED NEVER cancels an ACTIVE Subscription or reactivates terminal Subscription', async () => {
      const { subscriptions, emitOrderTransition } = wireModule(
        {
          id: 'ord-init',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          subscriptionId: 'sub-active',
        },
        {
          id: 'sub-active',
          status: SubscriptionStatus.ACTIVE,
          cycleNumber: 1,
        },
      );

      await emitOrderTransition(OrderStatus.FULFILLED, OrderStatus.REFUNDED);
      expect(subscriptions.cancel).not.toHaveBeenCalled();
      expect(subscriptions.activateFromParentOrder).not.toHaveBeenCalled();
    });

    it('SUBSCRIPTION_INITIAL FAILED cancels never-activated Subscription but NOT an ACTIVE Subscription', async () => {
      // Never activated (PENDING_SETUP) -> cancels
      const h1 = wireModule(
        {
          id: 'ord-init-1',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          subscriptionId: 'sub-pending',
        },
        {
          id: 'sub-pending',
          status: SubscriptionStatus.PENDING_SETUP,
          cycleNumber: 0,
        },
      );
      await h1.emitOrderTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.FAILED,
      );
      expect(h1.subscriptions.cancel).toHaveBeenCalledTimes(1);

      // Already ACTIVE -> NOT cancelled
      const h2 = wireModule(
        {
          id: 'ord-init-2',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          subscriptionId: 'sub-active',
        },
        {
          id: 'sub-active',
          status: SubscriptionStatus.ACTIVE,
          cycleNumber: 1,
        },
      );
      await h2.emitOrderTransition(
        OrderStatus.AWAITING_FULFILLMENT,
        OrderStatus.FAILED,
      );
      expect(h2.subscriptions.cancel).not.toHaveBeenCalled();
    });

    it('historical cycle refund does NOT overwrite a newer Subscription.latestPaymentId', async () => {
      const { subscriptions, emitPaymentSnapshot } = wireModule(
        {
          id: 'ord-old',
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          subscriptionId: 'sub-1',
        },
        {
          id: 'sub-1',
          status: SubscriptionStatus.ACTIVE,
          latestOrderId: 'ord-cycle-2',
          latestPaymentId: 'pay-cycle-2',
        },
      );

      await emitPaymentSnapshot({
        subscriptionId: 'sub-1',
        paymentId: 'pay-cycle-1',
        paymentStatusSummary: 'refunded',
        orderId: 'ord-cycle-1',
      });

      expect(subscriptions.recordPaymentSnapshot).not.toHaveBeenCalled();
    });
  });
});

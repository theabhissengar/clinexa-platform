import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import {
  OrderStatus,
  OrderType,
  PaymentInitiator,
  PaymentLifecycleState,
  PaymentPurpose,
  PaymentStatus,
  ProductType,
  SubscriptionBillingInterval,
  SubscriptionPlanStatus,
  SubscriptionRenewalAttemptStatus,
  SubscriptionStatus,
  UserStatus,
} from '../../../generated/prisma';

import { OrderEditPolicyService } from '../orders/order-edit-policy.service';
import { OrderInventoryOrchestrator } from '../orders/order-inventory.orchestrator';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { OrderSnapshotService } from '../orders/order-snapshot.service';
import { OrderTotalsService } from '../orders/order-totals.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentProviderRegistry } from '../payments/payment-provider.registry';
import { PaymentsService } from '../payments/payments.service';
import {
  createIntegrationPrisma,
  integrationDatabaseUrl,
  shouldRunPostgresIntegration,
} from '../payments/postgres-integration.util';
import { SimulatedPaymentAdapter } from '../payments/simulated-payment.adapter';
import { SubscriptionEditPolicyService } from './subscription-edit-policy.service';
import { SubscriptionsLifecycleService } from './subscriptions-lifecycle.service';
import { SubscriptionsRenewalProcessor } from './subscriptions-renewal.processor';
import { SubscriptionsRenewalService } from './subscriptions-renewal.service';
import { SubscriptionsScheduleService } from './subscriptions-schedule.service';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsSnapshotService } from './subscriptions-snapshot.service';

const databaseUrl = integrationDatabaseUrl();
const describePostgres = shouldRunPostgresIntegration()
  ? describe
  : describe.skip;

describePostgres(
  'Unified Order Lifecycle, Capture Recovery, Multi-Payment Refunds & Subscription Concurrency (Postgres)',
  () => {
    const url = databaseUrl!;

    function makeConfig(): ConfigService {
      return {
        get: jest.fn((key: string) => {
          if (key === 'payments.provider') return 'simulated';
          if (key === 'payments.mode') return 'sandbox';
          if (key === 'payments.simulatedForce') return null;
          if (key === 'payments.webhookLeaseSeconds') return 45;
          if (key === 'payments.simulatedAuthHoldHours') return 168;
          return undefined;
        }),
        getOrThrow: jest.fn((key: string) => {
          if (key === 'payments.webhookSecret') return 'test-webhook-secret-16';
          throw new Error(`missing ${key}`);
        }),
      } as unknown as ConfigService;
    }

    it('concurrent ensurePendingSetupForInitialOrder creates exactly 1 Subscription enforced by DB unique constraint', async () => {
      const prisma = createIntegrationPrisma(url);
      await prisma.$connect();

      const tag = randomUUID().slice(0, 8);
      const user = await prisma.user.create({
        data: {
          email: `pg-sub-race-${tag}@clinexa.test`,
          firstName: 'Race',
          lastName: 'Patient',
          passwordHash: 'test-hash-not-real',
          status: UserStatus.ACTIVE,
        },
      });
      const product = await prisma.product.create({
        data: {
          name: `PG Sub Product ${tag}`,
          slug: `pg-sub-prod-${tag}`,
          productType: ProductType.SIMPLE_SUBSCRIPTION,
          lifecycleStatus: 'PUBLISHED',
          isRxEligible: false,
        },
      });
      const variant = await prisma.productVariant.create({
        data: {
          productId: product.id,
          sku: `PG-SKU-${tag}`,
          label: 'Default',
          priceCents: 4900,
          salePriceCents: 4900,
          currency: 'USD',
        },
      });
      const plan = await prisma.subscriptionPlan.create({
        data: {
          name: `PG Plan ${tag}`,
          slug: `pg-plan-${tag}`,
          lifecycleStatus: SubscriptionPlanStatus.PUBLISHED,
          billingInterval: SubscriptionBillingInterval.MONTH,
          intervalCount: 1,
          priceCents: 4900,
          productBindings: [
            { productId: product.id, variantId: variant.id, quantity: 1 },
          ],
        },
      });
      const order = await prisma.order.create({
        data: {
          orderNumber: `ORD-PG-${tag}`,
          patientUserId: user.id,
          orderType: OrderType.SUBSCRIPTION_INITIAL,
          status: OrderStatus.PAYMENT_PENDING,
          subtotalCents: 4900,
          totalCents: 4900,
          currency: 'USD',
        },
      });

      const subService = new SubscriptionsService(
        prisma as never,
        new SubscriptionsLifecycleService(),
        new SubscriptionsSnapshotService(),
        new SubscriptionsScheduleService(),
        new SubscriptionEditPolicyService(),
        new SubscriptionsRenewalService(prisma as never),
      );
      const ordersService = new OrdersService(
        prisma as never,
        new OrderLifecycleService(),
        new OrderTotalsService(),
        new OrderSnapshotService(),
        new OrderEditPolicyService(),
        {
          applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
          applyOverrideInventory: jest.fn().mockResolvedValue(undefined),
        } as unknown as OrderInventoryOrchestrator,
      );
      subService.setSideEffectHooks({
        onLinkOrderToSubscription: (orderId, subscriptionId, tx) =>
          ordersService.linkOrderToSubscription(orderId, subscriptionId, tx),
      });

      try {
        const [a, b] = await Promise.all([
          subService.ensurePendingSetupForInitialOrder({
            orderId: order.id,
            patientUserId: user.id,
            planId: plan.id,
            source: 'checkout',
          }),
          subService.ensurePendingSetupForInitialOrder({
            orderId: order.id,
            patientUserId: user.id,
            planId: plan.id,
            source: 'checkout',
          }),
        ]);

        expect(a.id).toBe(b.id);
        const count = await prisma.subscription.count({
          where: { initialOrderId: order.id },
        });
        expect(count).toBe(1);

        const refreshedOrder = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(refreshedOrder.subscriptionId).toBe(a.id);
      } finally {
        await prisma.order.updateMany({
          where: { id: order.id },
          data: { subscriptionId: null },
        });
        await prisma.subscriptionActivity.deleteMany({
          where: { subscription: { initialOrderId: order.id } },
        });
        await prisma.subscriptionStatusHistory.deleteMany({
          where: { subscription: { initialOrderId: order.id } },
        });
        await prisma.subscriptionItem.deleteMany({
          where: { subscription: { initialOrderId: order.id } },
        });
        await prisma.subscription.deleteMany({
          where: { initialOrderId: order.id },
        });
        await prisma.order.deleteMany({ where: { id: order.id } });
        await prisma.subscriptionPlan.deleteMany({ where: { id: plan.id } });
        await prisma.productVariant.deleteMany({ where: { id: variant.id } });
        await prisma.product.deleteMany({ where: { id: product.id } });
        await prisma.user.deleteMany({ where: { id: user.id } });
        await prisma.$disconnect();
      }
    });

    it('multi-payment order auto-transitions to REFUNDED ONLY after ALL captured payments are refunded', async () => {
      const prisma = createIntegrationPrisma(url);
      await prisma.$connect();

      const config = makeConfig();
      const payments = new PaymentsService(
        prisma as never,
        config,
        new SimulatedPaymentAdapter(config),
        new PaymentProviderRegistry(config),
      );
      const orders = new OrdersService(
        prisma as never,
        new OrderLifecycleService(),
        new OrderTotalsService(),
        new OrderSnapshotService(),
        new OrderEditPolicyService(),
        {
          applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
          applyOverrideInventory: jest.fn().mockResolvedValue(undefined),
        } as unknown as OrderInventoryOrchestrator,
        undefined,
        payments,
      );
      payments.setOutcomeHandlers({
        onRefundSucceeded: (input) => orders.recordRefundedTotal(input),
      });

      const tag = randomUUID().slice(0, 8);
      const user = await prisma.user.create({
        data: {
          email: `pg-multi-ref-${tag}@clinexa.test`,
          firstName: 'Multi',
          lastName: 'Refund',
          passwordHash: 'test-hash-not-real',
          status: UserStatus.ACTIVE,
        },
      });
      const order = await prisma.order.create({
        data: {
          orderNumber: `ORD-MR-${tag}`,
          patientUserId: user.id,
          orderType: OrderType.ONE_TIME,
          status: OrderStatus.FULFILLED,
          subtotalCents: 8000,
          totalCents: 8000,
          currency: 'USD',
        },
      });
      const p1 = await prisma.payment.create({
        data: {
          orderId: order.id,
          amountCents: 5000,
          capturedAmountCents: 5000,
          currency: 'USD',
          status: PaymentStatus.AUTHORIZED_OR_CAPTURED,
          lifecycleState: PaymentLifecycleState.CAPTURED,
          purpose: PaymentPurpose.CHECKOUT,
          initiator: PaymentInitiator.CHECKOUT,
          provider: 'simulated',
          providerPaymentRef: `sim_p1_${tag}`,
          providerCaptureRef: `sim_c1_${tag}`,
          idempotencyKey: `it-mr-p1-${tag}`,
        },
      });
      const p2 = await prisma.payment.create({
        data: {
          orderId: order.id,
          amountCents: 3000,
          capturedAmountCents: 3000,
          currency: 'USD',
          status: PaymentStatus.AUTHORIZED_OR_CAPTURED,
          lifecycleState: PaymentLifecycleState.CAPTURED,
          purpose: PaymentPurpose.CHECKOUT,
          initiator: PaymentInitiator.CHECKOUT,
          provider: 'simulated',
          providerPaymentRef: `sim_p2_${tag}`,
          providerCaptureRef: `sim_c2_${tag}`,
          idempotencyKey: `it-mr-p2-${tag}`,
        },
      });

      try {
        // Refund payment 1 completely ($50 of $80) -> Order MUST stay FULFILLED
        await payments.initiateRefund({
          paymentId: p1.id,
          amountCents: 5000,
          reason: 'Refund first payment',
          actorUserId: user.id,
          idempotencyKey: `${p1.id}:${randomUUID()}`,
        });
        const afterFirst = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(afterFirst.status).toBe(OrderStatus.FULFILLED);
        expect(afterFirst.refundedTotalCents).toBe(5000);

        // Refund payment 2 completely ($30 remaining) -> Order MUST auto-transition to REFUNDED
        await payments.initiateRefund({
          paymentId: p2.id,
          amountCents: 3000,
          reason: 'Refund second payment',
          actorUserId: user.id,
          idempotencyKey: `${p2.id}:${randomUUID()}`,
        });
        const afterSecond = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(afterSecond.status).toBe(OrderStatus.REFUNDED);
        expect(afterSecond.refundedTotalCents).toBe(8000);
      } finally {
        await prisma.refund.deleteMany({
          where: { paymentId: { in: [p1.id, p2.id] } },
        });
        await prisma.payment.deleteMany({
          where: { id: { in: [p1.id, p2.id] } },
        });
        await prisma.orderActivity.deleteMany({ where: { orderId: order.id } });
        await prisma.orderStatusHistory.deleteMany({
          where: { orderId: order.id },
        });
        await prisma.order.deleteMany({ where: { id: order.id } });
        await prisma.user.deleteMany({ where: { id: user.id } });
        await prisma.$disconnect();
      }
    });

    it('stale renewal worker with lost claimToken cannot advance Subscription cycleNumber', async () => {
      const prisma = createIntegrationPrisma(url);
      await prisma.$connect();

      const config = makeConfig();
      const payments = new PaymentsService(
        prisma as never,
        config,
        new SimulatedPaymentAdapter(config),
        new PaymentProviderRegistry(config),
      );
      const renewalSvc = new SubscriptionsRenewalService(prisma as never);
      const subService = new SubscriptionsService(
        prisma as never,
        new SubscriptionsLifecycleService(),
        new SubscriptionsSnapshotService(),
        new SubscriptionsScheduleService(),
        new SubscriptionEditPolicyService(),
        renewalSvc,
      );
      const processor = new SubscriptionsRenewalProcessor(
        prisma as never,
        subService,
        renewalSvc,
        new SubscriptionsScheduleService(),
        {} as never,
        payments,
        {} as never,
        config,
      );

      const tag = randomUUID().slice(0, 8);
      const user = await prisma.user.create({
        data: {
          email: `pg-lease-${tag}@clinexa.test`,
          firstName: 'Lease',
          lastName: 'Guard',
          passwordHash: 'test-hash-not-real',
          status: UserStatus.ACTIVE,
        },
      });
      const plan = await prisma.subscriptionPlan.create({
        data: {
          name: `PG Lease Plan ${tag}`,
          slug: `pg-lease-plan-${tag}`,
          lifecycleStatus: SubscriptionPlanStatus.PUBLISHED,
          billingInterval: SubscriptionBillingInterval.MONTH,
          intervalCount: 1,
          priceCents: 3000,
          productBindings: [],
        },
      });
      const order = await prisma.order.create({
        data: {
          orderNumber: `ORD-LG-${tag}`,
          patientUserId: user.id,
          orderType: OrderType.SUBSCRIPTION_RENEWAL,
          status: OrderStatus.AWAITING_FULFILLMENT,
          subtotalCents: 3000,
          totalCents: 3000,
          currency: 'USD',
        },
      });
      const now = new Date();
      const sub = await prisma.subscription.create({
        data: {
          subscriptionNumber: `SUB-LG-${tag}`,
          patientUserId: user.id,
          planId: plan.id,
          status: SubscriptionStatus.ACTIVE,
          cycleNumber: 1,
          currentPeriodStart: new Date(now.getTime() - 30 * 86_400_000),
          currentPeriodEnd: new Date(now.getTime() - 60_000),
          nextRenewalAt: new Date(now.getTime() - 60_000),
        },
      });
      await prisma.order.update({
        where: { id: order.id },
        data: { subscriptionId: sub.id },
      });
      const payment = await prisma.payment.create({
        data: {
          orderId: order.id,
          subscriptionId: sub.id,
          amountCents: 3000,
          capturedAmountCents: 3000,
          currency: 'USD',
          status: PaymentStatus.AUTHORIZED_OR_CAPTURED,
          lifecycleState: PaymentLifecycleState.CAPTURED,
          purpose: PaymentPurpose.RENEWAL,
          initiator: PaymentInitiator.RENEWAL,
          provider: 'simulated',
          providerPaymentRef: `sim_lg_${tag}`,
          providerCaptureRef: `sim_lgc_${tag}`,
          idempotencyKey: `it-lg-pay-${tag}`,
        },
      });
      const attempt = await prisma.subscriptionRenewalAttempt.create({
        data: {
          subscriptionId: sub.id,
          billingPeriodKey: `2026-11-${tag}`,
          source: 'scheduler',
          status: SubscriptionRenewalAttemptStatus.PENDING,
          orderId: order.id,
          paymentId: payment.id,
          claimToken: 'worker-B-active-token',
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });

      try {
        // Stale Worker A tries to finalize with its lost claimToken -> must be ignored!
        await processor.completeRenewalOnCapture({
          subscriptionId: sub.id,
          billingPeriodKey: attempt.billingPeriodKey,
          paymentId: payment.id,
          orderId: order.id,
          source: 'scheduler',
          claimToken: 'worker-A-stale-token',
        });
        const subAfterStale = await prisma.subscription.findUniqueOrThrow({
          where: { id: sub.id },
        });
        expect(subAfterStale.cycleNumber).toBe(1);

        // Active Worker B finalizes with matching claimToken -> succeeds ONCE!
        await processor.completeRenewalOnCapture({
          subscriptionId: sub.id,
          billingPeriodKey: attempt.billingPeriodKey,
          paymentId: payment.id,
          orderId: order.id,
          source: 'scheduler',
          claimToken: 'worker-B-active-token',
        });
        const subAfterActive = await prisma.subscription.findUniqueOrThrow({
          where: { id: sub.id },
        });
        expect(subAfterActive.cycleNumber).toBe(2);
      } finally {
        await prisma.order.updateMany({
          where: { id: order.id },
          data: { subscriptionId: null },
        });
        await prisma.subscriptionActivity.deleteMany({
          where: { subscriptionId: sub.id },
        });
        await prisma.subscriptionStatusHistory.deleteMany({
          where: { subscriptionId: sub.id },
        });
        await prisma.subscriptionRenewalAttempt.deleteMany({
          where: { id: attempt.id },
        });
        await prisma.payment.deleteMany({ where: { id: payment.id } });
        await prisma.order.deleteMany({ where: { id: order.id } });
        await prisma.subscription.deleteMany({ where: { id: sub.id } });
        await prisma.subscriptionPlan.deleteMany({ where: { id: plan.id } });
        await prisma.user.deleteMany({ where: { id: user.id } });
        await prisma.$disconnect();
      }
    });
  },
);

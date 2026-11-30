import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  NoteVisibility,
  OrderStatus,
  OrderType,
  PaymentLifecycleState,
  PaymentStatus,
} from '../../../generated/prisma';

import { ErrorCodes } from '../../common/constants/error-codes';
import { enrichNotesWithAuthors } from '../../common/utils/note-author.util';
import { OrderEditPolicyService } from './order-edit-policy.service';
import { OrderInventoryOrchestrator } from './order-inventory.orchestrator';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrderSnapshotService } from './order-snapshot.service';
import { OrderTotalsService } from './order-totals.service';
import { OrdersService } from './orders.service';

describe('Unified Order Lifecycle, Capture-Before-Commit, Crash Recovery & Notes Author Enrichment', () => {
  function createHarness(orderOverrides: Record<string, unknown> = {}) {
    const baseOrder = {
      id: 'ord-1',
      orderNumber: 'ORD-00001',
      patientUserId: 'user-1',
      subscriptionId: null,
      orderType: OrderType.ONE_TIME,
      status: OrderStatus.CLINICAL_APPROVED,
      isRxOrder: true,
      requiresClinicalReview: true,
      totalCents: 10000,
      subtotalCents: 10000,
      discountTotalCents: 0,
      shippingTotalCents: 0,
      taxTotalCents: 0,
      adjustmentTotalCents: 0,
      refundedTotalCents: 0,
      currency: 'USD',
      shippedAt: null,
      trackingNumber: null,
      carrier: null,
      deletedAt: null,
      archivedAt: null,
      items: [],
      addresses: [],
      ...orderOverrides,
    };

    let currentStatus = baseOrder.status as OrderStatus;
    let failTransactionOnce = false;

    const tx = {
      order: {
        findUnique: jest
          .fn()
          .mockImplementation(() =>
            Promise.resolve({ ...baseOrder, status: currentStatus }),
          ),
        findUniqueOrThrow: jest.fn().mockImplementation(() =>
          Promise.resolve({
            ...baseOrder,
            status: currentStatus,
            statusHistory: [],
          }),
        ),
        updateMany: jest
          .fn()
          .mockImplementation(
            ({
              where,
              data,
            }: {
              where: { status?: OrderStatus };
              data: { status: OrderStatus };
            }) => {
              if (where.status && where.status !== currentStatus) {
                return Promise.resolve({ count: 0 });
              }
              currentStatus = data.status;
              return Promise.resolve({ count: 1 });
            },
          ),
        update: jest
          .fn()
          .mockImplementation(
            ({ data }: { data: { status?: OrderStatus } }) => {
              if (data.status) currentStatus = data.status;
              return Promise.resolve({ ...baseOrder, status: currentStatus });
            },
          ),
      },
      orderStatusHistory: {
        create: jest.fn().mockResolvedValue({ id: 'hist-1' }),
      },
      orderActivity: {
        create: jest.fn().mockResolvedValue({ id: 'act-1' }),
      },
    };

    const prisma = {
      order: tx.order,
      orderStatusHistory: tx.orderStatusHistory,
      orderActivity: tx.orderActivity,
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'staff-1',
            displayName: 'Dr. Jane Ops',
            firstName: 'Jane',
            lastName: 'Ops',
            email: 'jane@clinexa.test',
          },
        ]),
      },
      $transaction: jest
        .fn()
        .mockImplementation(
          async (fn: (client: typeof tx) => Promise<unknown>) => {
            if (failTransactionOnce) {
              failTransactionOnce = false;
              throw new Error('simulated_db_commit_crash');
            }
            return fn(tx);
          },
        ),
    };

    const inventory = {
      applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
      applyOverrideInventory: jest.fn().mockResolvedValue(undefined),
    } as unknown as OrderInventoryOrchestrator;

    const onPayment = jest.fn().mockResolvedValue(undefined);
    const onStatusTransition = jest.fn().mockResolvedValue(undefined);
    const getOrderPaymentSummary = jest.fn().mockResolvedValue({
      orderId: 'ord-1',
      totalCapturedCents: 0,
      totalRefundedCents: 0,
      totalReservedRefundCents: 0,
      totalRefundableCents: 0,
      hasCapturedFunds: false,
      hasAmbiguousCapture: false,
      hasPendingAuthorization: false,
      hasOpenAuthorization: true,
      hasPendingRefund: false,
      allCapturedFullyRefunded: false,
      payments: [],
      capturedPayments: [],
      ambiguousCapturePayments: [],
      pendingAuthorizationPayments: [],
      openAuthorizedPayments: [],
      voidedOrFailedPayments: [],
    });

    const paymentsMock = {
      getOrderPaymentSummary,
      handleOrderPaymentHook: onPayment,
    };

    const service = new OrdersService(
      prisma as never,
      new OrderLifecycleService(),
      new OrderTotalsService(),
      new OrderSnapshotService(),
      new OrderEditPolicyService(),
      inventory,
      undefined,
      paymentsMock as never,
    );

    service.setSideEffectHooks({
      onPayment,
      onStatusTransition,
    });

    return {
      service,
      prisma,
      tx,
      inventory,
      onPayment,
      onStatusTransition,
      getOrderPaymentSummary,
      setFailTransactionOnce: (val: boolean) => {
        failTransactionOnce = val;
      },
      getStatus: () => currentStatus,
    };
  }

  it('captures BEFORE committing DB transition into AWAITING_FULFILLMENT and does not duplicate capture post-commit', async () => {
    const h = createHarness({
      status: OrderStatus.CLINICAL_APPROVED,
      isRxOrder: true,
    });

    const callOrder: string[] = [];
    h.onPayment.mockImplementation((event: string) => {
      callOrder.push(`payment:${event}`);
      return Promise.resolve();
    });
    h.prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        callOrder.push('tx:begin');
        return fn(h.tx);
      },
    );

    const res = await h.service.transitionOrder({
      orderId: 'ord-1',
      toStatus: OrderStatus.AWAITING_FULFILLMENT,
      actorUserId: 'staff-1',
      source: 'guardian',
    });

    expect(res.status).toBe(OrderStatus.AWAITING_FULFILLMENT);
    expect(callOrder).toEqual(['payment:capture_required', 'tx:begin']);
    expect(h.onPayment).toHaveBeenCalledTimes(1);
    expect(h.onStatusTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'ord-1',
        fromStatus: OrderStatus.CLINICAL_APPROVED,
        toStatus: OrderStatus.AWAITING_FULFILLMENT,
      }),
    );
  });

  it('blocks transition into AWAITING_FULFILLMENT if capture-before-commit fails (DB remains unchanged)', async () => {
    const h = createHarness({
      status: OrderStatus.CLINICAL_APPROVED,
      isRxOrder: true,
    });
    h.onPayment.mockRejectedValueOnce(
      new ConflictException({
        code: ErrorCodes.PAY_PROVIDER_UNAVAILABLE,
        message: 'capture failed at PSP',
      }),
    );

    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.AWAITING_FULFILLMENT,
        actorUserId: 'staff-1',
        source: 'guardian',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.getStatus()).toBe(OrderStatus.CLINICAL_APPROVED);
  });

  it('Sub-case D2 crash recovery: capture succeeds, DB commit crashes, retry recovers cleanly without double capture', async () => {
    const h = createHarness({
      status: OrderStatus.CLINICAL_APPROVED,
      isRxOrder: true,
      totalCents: 10000,
    });

    let providerCaptureCount = 0;
    h.onPayment.mockImplementation(async (event: string) => {
      if (event === 'capture_required') {
        // Simulate PaymentsService checking order-wide summary and skipping if already captured
        const summary = (await h.getOrderPaymentSummary('ord-1')) as {
          totalCapturedCents: number;
        };
        if (summary.totalCapturedCents >= 10000) return;
        providerCaptureCount += 1;
        h.getOrderPaymentSummary.mockResolvedValue({
          orderId: 'ord-1',
          totalCapturedCents: 10000,
          totalRefundedCents: 0,
          totalReservedRefundCents: 0,
          totalRefundableCents: 10000,
          hasCapturedFunds: true,
          hasAmbiguousCapture: false,
          hasPendingAuthorization: false,
          hasOpenAuthorization: false,
          hasPendingRefund: false,
          allCapturedFullyRefunded: false,
          payments: [
            {
              id: 'pay-1',
              amountCents: 10000,
              capturedAmountCents: 10000,
              refundedAmountCents: 0,
              currency: 'USD',
              status: PaymentStatus.AUTHORIZED_OR_CAPTURED,
              lifecycleState: PaymentLifecycleState.CAPTURED,
              purpose: 'ORDER_CHARGE',
              providerPaymentRef: 'pi_1',
              providerCaptureRef: 'ch_1',
              refundedCents: 0,
              reservedRefundCents: 0,
              refundableCents: 10000,
            },
          ],
          capturedPayments: [],
          ambiguousCapturePayments: [],
          pendingAuthorizationPayments: [],
          openAuthorizedPayments: [],
          voidedOrFailedPayments: [],
        });
      }
    });

    // Inject DB commit failure right after provider capture succeeds
    h.setFailTransactionOnce(true);
    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.AWAITING_FULFILLMENT,
        actorUserId: 'staff-1',
        source: 'guardian',
      }),
    ).rejects.toThrow('simulated_db_commit_crash');

    expect(providerCaptureCount).toBe(1);
    expect(h.getStatus()).toBe(OrderStatus.CLINICAL_APPROVED);

    // Retry transition: must succeed WITHOUT calling provider capture a second time
    const recovered = await h.service.transitionOrder({
      orderId: 'ord-1',
      toStatus: OrderStatus.AWAITING_FULFILLMENT,
      actorUserId: 'staff-1',
      source: 'reconcile',
    });

    expect(recovered.status).toBe(OrderStatus.AWAITING_FULFILLMENT);
    expect(providerCaptureCount).toBe(1);
    expect(h.onStatusTransition).toHaveBeenCalledTimes(1);
  });

  it('blocks FULFILLED -> CANCELLED when order is already dispatched (shippedAt or trackingNumber)', async () => {
    const h = createHarness({
      status: OrderStatus.FULFILLED,
      shippedAt: new Date('2026-11-30T10:00:00Z'),
      trackingNumber: '1Z999AA101',
    });

    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.CANCELLED,
        actorUserId: 'staff-1',
        source: 'crm',
      }),
    ).rejects.toMatchObject({
      response: {
        code: ErrorCodes.ORD_CANCEL_AFTER_DISPATCH_FORBIDDEN,
      },
    });
    expect(h.getStatus()).toBe(OrderStatus.FULFILLED);
  });

  it('enforces strict manual FAILED rules: requires >=3-char reason and blocks if captured/ambiguous/refunding', async () => {
    const h = createHarness({
      status: OrderStatus.PAYMENT_PENDING,
    });

    // Missing / short reason rejected
    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.FAILED,
        reason: 'no',
        actorUserId: 'staff-1',
        source: 'guardian',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Captured funds present -> blocked
    h.getOrderPaymentSummary.mockResolvedValueOnce({
      orderId: 'ord-1',
      totalCapturedCents: 10000,
      totalRefundedCents: 0,
      totalReservedRefundCents: 0,
      totalRefundableCents: 10000,
      hasCapturedFunds: true,
      hasAmbiguousCapture: false,
      hasPendingAuthorization: false,
      hasOpenAuthorization: false,
      hasPendingRefund: false,
      allCapturedFullyRefunded: false,
      payments: [],
      capturedPayments: [],
      ambiguousCapturePayments: [],
      pendingAuthorizationPayments: [],
      openAuthorizedPayments: [],
      voidedOrFailedPayments: [],
    });
    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.FAILED,
        reason: 'payment issue',
        actorUserId: 'staff-1',
        source: 'guardian',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Valid reason + no captured/ambiguous funds -> succeeds and triggers void_authorization_only
    const res = await h.service.transitionOrder({
      orderId: 'ord-1',
      toStatus: OrderStatus.FAILED,
      reason: 'Customer abandoned payment setup',
      actorUserId: 'staff-1',
      source: 'guardian',
    });
    expect(res.status).toBe(OrderStatus.FAILED);
    expect(h.onPayment).toHaveBeenCalledWith(
      'void_authorization_only',
      'ord-1',
    );
  });

  it('forbids manual REFUNDED in both transitionOrder and Class D overrideOrder', async () => {
    const h = createHarness({ status: OrderStatus.FULFILLED });

    await expect(
      h.service.transitionOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.REFUNDED,
        actorUserId: 'staff-1',
        source: 'guardian',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      h.service.overrideOrder({
        orderId: 'ord-1',
        toStatus: OrderStatus.REFUNDED,
        reason: 'Trying manual refund override',
        actorUserId: 'super-1',
        classDAuthorized: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enriches Order/Subscription notes with a SINGLE batched User query (zero N+1)', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'staff-1',
        displayName: 'Dr. Jane Ops',
        firstName: 'Jane',
        lastName: 'Ops',
        email: 'jane@clinexa.test',
      },
      {
        id: 'staff-2',
        displayName: null,
        firstName: 'Alex',
        lastName: 'Care',
        email: 'alex@clinexa.test',
      },
    ]);

    const enriched = await enrichNotesWithAuthors({ user: { findMany } }, [
      {
        id: 'n1',
        authorUserId: 'staff-1',
        body: 'First',
        visibility: NoteVisibility.PRIVATE,
      },
      {
        id: 'n2',
        authorUserId: 'staff-1',
        body: 'Second',
        visibility: NoteVisibility.USER_VISIBLE,
      },
      {
        id: 'n3',
        authorUserId: 'staff-2',
        body: 'Third',
        visibility: NoteVisibility.PRIVATE,
      },
      {
        id: 'n4',
        authorUserId: 'missing-user',
        body: 'Fourth',
        visibility: NoteVisibility.PRIVATE,
      },
    ]);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(enriched[0].authorName).toBe('Dr. Jane Ops');
    expect(enriched[0].author).toEqual({
      id: 'staff-1',
      displayName: 'Dr. Jane Ops',
      email: 'jane@clinexa.test',
    });
    expect(enriched[2].authorName).toBe('Alex Care');
    expect(enriched[3].author).toBeNull();
    expect(enriched[3].authorName).toBeNull();
  });
});

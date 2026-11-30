import { OrderStatus } from '../../../generated/prisma';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrdersService } from './orders.service';

describe('OrdersService.recordRefundedTotal (Phase 7 audit + automatic REFUNDED)', () => {
  it('attributes actor from Refund.actorUserId and is idempotent per refundId', async () => {
    const activities: Array<Record<string, unknown>> = [];
    const prisma = {
      refund: {
        findUnique: jest.fn().mockResolvedValue({ actorUserId: 'staff-actor' }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'ord-1',
              status: OrderStatus.FULFILLED,
            }),
            update: jest.fn().mockResolvedValue({}),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          orderActivity: {
            findMany: jest.fn().mockImplementation(() =>
              Promise.resolve(
                activities.map((a) => ({
                  id: a.id,
                  metadata: a.metadata,
                })),
              ),
            ),
            create: jest
              .fn()
              .mockImplementation(
                ({ data }: { data: Record<string, unknown> }) => {
                  activities.push({
                    id: `act-${activities.length + 1}`,
                    ...data,
                  });
                  return Promise.resolve(data);
                },
              ),
          },
          orderStatusHistory: { create: jest.fn().mockResolvedValue({}) },
        };
        await fn(tx);
      },
    };

    const service = Object.create(OrdersService.prototype) as OrdersService;
    (service as unknown as { prisma: typeof prisma }).prisma = prisma;
    (service as unknown as { lifecycle: OrderLifecycleService }).lifecycle =
      new OrderLifecycleService();
    (
      service as unknown as {
        inventory: { applyTransitionIntent: jest.Mock };
      }
    ).inventory = {
      applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
    };

    const input = {
      orderId: 'ord-1',
      refundedTotalCents: 500,
      paymentId: 'pay-1',
      refundId: 'ref-1',
    };

    await service.recordRefundedTotal(input);
    await service.recordRefundedTotal(input);

    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({
      orderId: 'ord-1',
      actorUserId: 'staff-actor',
      kind: 'payment_refunded',
      metadata: {
        paymentId: 'pay-1',
        refundId: 'ref-1',
        refundedTotalCents: 500,
        actorUserId: 'staff-actor',
      },
    });
  });

  it('preserves null actor for system-originated refunds and does not transition on partial refund', async () => {
    const activities: Array<Record<string, unknown>> = [];
    const statusHistoryCreate = jest.fn().mockResolvedValue({});
    const orderUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refund: {
        findUnique: jest.fn().mockResolvedValue({ actorUserId: null }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'ord-2',
              status: OrderStatus.FULFILLED,
            }),
            update: jest.fn().mockResolvedValue({}),
            updateMany: orderUpdateMany,
          },
          orderActivity: {
            findMany: jest.fn().mockResolvedValue([]),
            create: jest
              .fn()
              .mockImplementation(
                ({ data }: { data: Record<string, unknown> }) => {
                  activities.push(data);
                  return Promise.resolve(data);
                },
              ),
          },
          orderStatusHistory: { create: statusHistoryCreate },
        };
        await fn(tx);
      },
    };

    const service = Object.create(OrdersService.prototype) as OrdersService;
    (service as unknown as { prisma: typeof prisma }).prisma = prisma;
    (service as unknown as { lifecycle: OrderLifecycleService }).lifecycle =
      new OrderLifecycleService();
    (
      service as unknown as {
        inventory: { applyTransitionIntent: jest.Mock };
      }
    ).inventory = {
      applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
    };

    await service.recordRefundedTotal({
      orderId: 'ord-2',
      refundedTotalCents: 100,
      paymentId: 'pay-2',
      refundId: 'ref-2',
      allCapturedFullyRefunded: false,
    });

    expect(activities[0]).toMatchObject({
      actorUserId: null,
      metadata: { actorUserId: null, refundId: 'ref-2' },
    });
    expect(orderUpdateMany).not.toHaveBeenCalled();
    expect(statusHistoryCreate).not.toHaveBeenCalled();
  });

  it('auto-transitions Order to REFUNDED via CAS when allCapturedFullyRefunded is true', async () => {
    const activities: Array<Record<string, unknown>> = [];
    const statusHistoryCreate = jest.fn().mockResolvedValue({});
    const orderUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refund: {
        findUnique: jest.fn().mockResolvedValue({ actorUserId: 'staff-1' }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'ord-3',
              status: OrderStatus.FULFILLED,
            }),
            update: jest.fn().mockResolvedValue({}),
            updateMany: orderUpdateMany,
          },
          orderActivity: {
            findMany: jest.fn().mockResolvedValue([]),
            create: jest
              .fn()
              .mockImplementation(
                ({ data }: { data: Record<string, unknown> }) => {
                  activities.push(data);
                  return Promise.resolve(data);
                },
              ),
          },
          orderStatusHistory: { create: statusHistoryCreate },
        };
        await fn(tx);
      },
    };

    const service = Object.create(OrdersService.prototype) as OrdersService;
    (service as unknown as { prisma: typeof prisma }).prisma = prisma;
    (service as unknown as { lifecycle: OrderLifecycleService }).lifecycle =
      new OrderLifecycleService();
    (
      service as unknown as {
        inventory: { applyTransitionIntent: jest.Mock };
      }
    ).inventory = {
      applyTransitionIntent: jest.fn().mockResolvedValue(undefined),
    };

    await service.recordRefundedTotal({
      orderId: 'ord-3',
      refundedTotalCents: 1000,
      paymentId: 'pay-3',
      refundId: 'ref-3',
      allCapturedFullyRefunded: true,
    });

    expect(orderUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'ord-3',
        status: OrderStatus.FULFILLED,
        deletedAt: null,
      },
      data: {
        status: OrderStatus.REFUNDED,
        paymentStatusSummary: 'refunded',
      },
    });
    expect(statusHistoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          orderId: 'ord-3',
          fromStatus: OrderStatus.FULFILLED,
          toStatus: OrderStatus.REFUNDED,
        }) as unknown,
      }) as unknown,
    );
  });
});

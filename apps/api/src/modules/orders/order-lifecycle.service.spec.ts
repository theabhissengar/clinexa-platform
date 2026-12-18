import { BadRequestException } from '@nestjs/common';
import { OrderStatus } from '../../../generated/prisma';

import { ErrorCodes } from '../../common/constants/error-codes';
import { OrderLifecycleService } from './order-lifecycle.service';

describe('OrderLifecycleService', () => {
  const service = new OrderLifecycleService();

  it('allows the canonical happy paths', () => {
    expect(() =>
      service.assertTransition(OrderStatus.DRAFT, OrderStatus.PAYMENT_PENDING),
    ).not.toThrow();
    expect(() =>
      service.assertTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.AWAITING_CLINICAL_REVIEW,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.AWAITING_FULFILLMENT,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertTransition(
        OrderStatus.AWAITING_CLINICAL_REVIEW,
        OrderStatus.CLINICAL_APPROVED,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertTransition(
        OrderStatus.CLINICAL_APPROVED,
        OrderStatus.AWAITING_FULFILLMENT,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertTransition(
        OrderStatus.AWAITING_FULFILLMENT,
        OrderStatus.FULFILLED,
      ),
    ).not.toThrow();
  });

  it('rejects illegal and terminal reopen transitions', () => {
    const illegal: Array<[OrderStatus, OrderStatus]> = [
      [OrderStatus.DRAFT, OrderStatus.FULFILLED],
      [OrderStatus.DRAFT, OrderStatus.AWAITING_CLINICAL_REVIEW],
      [OrderStatus.PAYMENT_PENDING, OrderStatus.FULFILLED],
      [OrderStatus.AWAITING_CLINICAL_REVIEW, OrderStatus.AWAITING_FULFILLMENT],
      [OrderStatus.CLINICAL_DECLINED, OrderStatus.FULFILLED],
      [OrderStatus.CLINICAL_DECLINED, OrderStatus.CLINICAL_APPROVED],
      [OrderStatus.FULFILLED, OrderStatus.AWAITING_CLINICAL_REVIEW],
      [OrderStatus.REFUNDED, OrderStatus.FULFILLED],
      [OrderStatus.CANCELLED, OrderStatus.FULFILLED],
      [OrderStatus.FULFILLED, OrderStatus.DRAFT],
    ];

    for (const [from, to] of illegal) {
      try {
        service.assertTransition(from, to);
        fail(`expected ${from} → ${to} to throw`);
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: ErrorCodes.ORD_INVALID_TRANSITION,
        });
      }
    }
  });

  it('marks fulfilled/cancelled/failed/refunded as terminal and allows guarded FULFILLED -> CANCELLED while forbidding manual REFUNDED', () => {
    expect(service.isTerminal(OrderStatus.FULFILLED)).toBe(true);
    expect(service.isTerminal(OrderStatus.CANCELLED)).toBe(true);
    expect(service.isTerminal(OrderStatus.FAILED)).toBe(true);
    expect(service.isTerminal(OrderStatus.REFUNDED)).toBe(true);
    expect(service.isTerminal(OrderStatus.DRAFT)).toBe(false);
    expect(service.allowedNext(OrderStatus.FULFILLED)).toEqual([
      OrderStatus.CANCELLED,
    ]);
    expect(service.allowedNext(OrderStatus.FAILED)).toEqual([]);
    // Manual REFUNDED must never appear in allowedNext for any status
    for (const status of Object.values(OrderStatus)) {
      expect(service.allowedNext(status)).not.toContain(OrderStatus.REFUNDED);
    }
    expect(
      service.paymentHookForTransition(
        OrderStatus.AWAITING_CLINICAL_REVIEW,
        OrderStatus.CLINICAL_DECLINED,
      ),
    ).toBe('void_authorization_only');
    expect(
      service.paymentHookForTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.FAILED,
      ),
    ).toBe('void_authorization_only');
  });

  it('requires capture for any transition into AWAITING_FULFILLMENT except from PAYMENT_PENDING', () => {
    expect(
      service.paymentHookForTransition(
        OrderStatus.CLINICAL_APPROVED,
        OrderStatus.AWAITING_FULFILLMENT,
      ),
    ).toBe('capture_required');
    expect(
      service.paymentHookForTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.AWAITING_FULFILLMENT,
      ),
    ).toBe('authorization_recorded');
  });

  it('maps inventory hooks for reserve-at-auth policy', () => {
    expect(
      service.inventoryHookForTransition(
        OrderStatus.PAYMENT_PENDING,
        OrderStatus.AWAITING_CLINICAL_REVIEW,
      ),
    ).toBe('reserve_on_auth_success');
    expect(
      service.inventoryHookForTransition(
        OrderStatus.AWAITING_FULFILLMENT,
        OrderStatus.FULFILLED,
      ),
    ).toBe('commit_on_fulfill');
    expect(
      service.inventoryHookForTransition(
        OrderStatus.FULFILLED,
        OrderStatus.REFUNDED,
      ),
    ).toBe('restock_on_post_fulfill_refund');
    expect(
      service.inventoryHookForTransition(
        OrderStatus.AWAITING_CLINICAL_REVIEW,
        OrderStatus.CLINICAL_DECLINED,
      ),
    ).toBe('release_on_cancel_or_decline');
  });
});

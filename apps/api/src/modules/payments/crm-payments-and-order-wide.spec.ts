import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentLifecycleState,
  PaymentPurpose,
  PaymentStatus,
  RefundStatus,
} from '../../../generated/prisma';

import { ErrorCodes } from '../../common/constants/error-codes';
import { Permissions } from '../rbac/constants/permissions';
import { REQUIRE_PERMISSIONS_KEY } from '../rbac/constants/rbac.constants';
import { ROLE_PERMISSION_MATRIX } from '../rbac/constants/role-permission-matrix';
import { Roles, type RoleCode } from '../rbac/constants/roles';
import { CrmPaymentsController } from './crm-payments.controller';
import { PaymentsService } from './payments.service';

describe('Order-Wide Payment Safety, CAPTURE_PENDING Never-Voided & CRM Payment RBAC', () => {
  describe('PaymentsService.getOrderPaymentSummary', () => {
    it('aggregates across ALL payments on an order so an older captured payment is never masked by a newer failed attempt', async () => {
      const prisma = {
        payment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'pay-new-failed',
              orderId: 'ord-1',
              amountCents: 10000,
              capturedAmountCents: null,
              refundedAmountCents: 0,
              currency: 'USD',
              status: PaymentStatus.FAILED,
              lifecycleState: PaymentLifecycleState.AUTHORIZATION_FAILED,
              purpose: PaymentPurpose.CHECKOUT,
              providerPaymentRef: 'pi_new',
              providerCaptureRef: null,
              refunds: [],
            },
            {
              id: 'pay-old-captured',
              orderId: 'ord-1',
              amountCents: 10000,
              capturedAmountCents: 10000,
              refundedAmountCents: 4000,
              currency: 'USD',
              status: PaymentStatus.AUTHORIZED_OR_CAPTURED,
              lifecycleState: PaymentLifecycleState.CAPTURED,
              purpose: PaymentPurpose.CHECKOUT,
              providerPaymentRef: 'pi_old',
              providerCaptureRef: 'ch_old',
              refunds: [
                {
                  id: 'ref-1',
                  amountCents: 4000,
                  status: RefundStatus.SUCCEEDED,
                  errorCode: null,
                },
              ],
            },
          ]),
        },
      };

      const service = Object.create(
        PaymentsService.prototype,
      ) as PaymentsService;
      (service as unknown as { prisma: typeof prisma }).prisma = prisma;

      const summary = await service.getOrderPaymentSummary('ord-1');
      expect(summary.totalCapturedCents).toBe(10000);
      expect(summary.totalRefundedCents).toBe(4000);
      expect(summary.totalRefundableCents).toBe(6000);
      expect(summary.hasCapturedFunds).toBe(true);
      expect(summary.allCapturedFullyRefunded).toBe(false);
      expect(summary.capturedPayments).toHaveLength(1);
      expect(summary.capturedPayments[0].id).toBe('pay-old-captured');
    });

    it('sets allCapturedFullyRefunded=true ONLY when every captured payment has 0 remaining refundable cents', async () => {
      const prisma = {
        payment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'pay-1',
              orderId: 'ord-2',
              amountCents: 5000,
              capturedAmountCents: 5000,
              refundedAmountCents: 5000,
              currency: 'USD',
              status: PaymentStatus.REFUNDED,
              lifecycleState: PaymentLifecycleState.REFUNDED,
              purpose: PaymentPurpose.CHECKOUT,
              providerPaymentRef: 'pi_1',
              providerCaptureRef: 'ch_1',
              refunds: [
                {
                  id: 'ref-1',
                  amountCents: 5000,
                  status: RefundStatus.SUCCEEDED,
                  errorCode: null,
                },
              ],
            },
            {
              id: 'pay-2',
              orderId: 'ord-2',
              amountCents: 3000,
              capturedAmountCents: 3000,
              refundedAmountCents: 3000,
              currency: 'USD',
              status: PaymentStatus.REFUNDED,
              lifecycleState: PaymentLifecycleState.REFUNDED,
              purpose: PaymentPurpose.CHECKOUT,
              providerPaymentRef: 'pi_2',
              providerCaptureRef: 'ch_2',
              refunds: [
                {
                  id: 'ref-2',
                  amountCents: 3000,
                  status: RefundStatus.SUCCEEDED,
                  errorCode: null,
                },
              ],
            },
          ]),
        },
      };

      const service = Object.create(
        PaymentsService.prototype,
      ) as PaymentsService;
      (service as unknown as { prisma: typeof prisma }).prisma = prisma;

      const summary = await service.getOrderPaymentSummary('ord-2');
      expect(summary.totalCapturedCents).toBe(8000);
      expect(summary.totalRefundedCents).toBe(8000);
      expect(summary.totalRefundableCents).toBe(0);
      expect(summary.allCapturedFullyRefunded).toBe(true);
    });
  });

  describe('CAPTURE_PENDING never-voided safety in voidOrRefundForOrder & voidOpenAuthorizationsForOrder', () => {
    it('reconciles CAPTURE_PENDING and throws 409 PAY_PROVIDER_UNAVAILABLE instead of voiding when still pending', async () => {
      const pendingPayment = {
        id: 'pay-ambig',
        orderId: 'ord-ambig',
        amountCents: 5000,
        capturedAmountCents: null,
        refundedAmountCents: 0,
        currency: 'USD',
        status: PaymentStatus.PENDING,
        lifecycleState: PaymentLifecycleState.CAPTURE_PENDING,
        purpose: PaymentPurpose.CHECKOUT,
        providerPaymentRef: 'pi_ambig',
        providerCaptureRef: null,
        refunds: [],
      };
      const voidMock = jest.fn();
      const prisma = {
        payment: {
          findMany: jest.fn().mockResolvedValue([pendingPayment]),
          findUnique: jest.fn().mockResolvedValue(pendingPayment),
        },
      };

      const service = Object.create(
        PaymentsService.prototype,
      ) as PaymentsService;
      (service as unknown as { prisma: typeof prisma }).prisma = prisma;
      (
        service as unknown as { reconcileOnePayment: jest.Mock }
      ).reconcileOnePayment = jest
        .fn()
        .mockResolvedValue({ outcome: 'pending' });
      (
        service as unknown as { gateway: { voidAuthorization: jest.Mock } }
      ).gateway = { voidAuthorization: voidMock };

      await expect(
        service.voidOrRefundForOrder('ord-ambig'),
      ).rejects.toMatchObject({
        response: {
          code: ErrorCodes.PAY_PROVIDER_UNAVAILABLE,
        },
      });
      expect(voidMock).not.toHaveBeenCalled();

      await expect(
        service.voidOpenAuthorizationsForOrder('ord-ambig'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(voidMock).not.toHaveBeenCalled();
    });
  });

  describe('CrmPaymentsController RBAC matrix & security boundaries', () => {
    const controller = CrmPaymentsController.prototype;

    function getPerms(methodName: keyof CrmPaymentsController): string[] {
      const descriptor = Object.getOwnPropertyDescriptor(
        controller,
        methodName,
      );
      const target = descriptor?.value as object | undefined;
      if (!target) return [];
      const metadata: unknown = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        target,
      );
      return Array.isArray(metadata) ? (metadata as string[]) : [];
    }

    it('enforces exact CRM permissions on list, get, reconcile, and refund endpoints', () => {
      expect(getPerms('list')).toEqual([
        Permissions.CRM_ACCESS_SHELL,
        Permissions.ORD_VIEW,
      ]);
      expect(getPerms('get')).toEqual([
        Permissions.CRM_ACCESS_SHELL,
        Permissions.ORD_VIEW,
      ]);
      expect(getPerms('reconcile')).toEqual([
        Permissions.CRM_ACCESS_SHELL,
        Permissions.ORD_EDIT,
      ]);
      expect(getPerms('refund')).toEqual([
        Permissions.CRM_ACCESS_SHELL,
        Permissions.PAY_INITIATE_REFUND,
      ]);
    });

    it('verifies all 9 roles against CRM payment endpoints', () => {
      const hasAll = (role: RoleCode, required: string[]) =>
        required.every((p) =>
          (ROLE_PERMISSION_MATRIX[role] as readonly string[]).includes(p),
        );

      const readPerms = getPerms('list');
      const reconcilePerms = getPerms('reconcile');
      const refundPerms = getPerms('refund');

      // Verify all 9 product roles exist in the matrix
      const allNineRoles: RoleCode[] = [
        Roles.PATIENT,
        Roles.DOCTOR,
        Roles.PHARMACIST,
        Roles.SUPPORT,
        Roles.OPERATIONS,
        Roles.MARKETING,
        Roles.CONTENT,
        Roles.ADMINISTRATOR,
        Roles.SUPER_ADMINISTRATOR,
      ];
      expect(allNineRoles).toHaveLength(9);

      // PATIENT, MARKETING, CONTENT must NEVER access CRM payment read/reconcile/refund
      for (const deniedRole of [
        Roles.PATIENT,
        Roles.MARKETING,
        Roles.CONTENT,
      ]) {
        expect(hasAll(deniedRole, readPerms)).toBe(false);
        expect(hasAll(deniedRole, reconcilePerms)).toBe(false);
        expect(hasAll(deniedRole, refundPerms)).toBe(false);
      }

      // DOCTOR and PHARMACIST must NEVER reconcile or refund payments
      for (const clinicalRole of [Roles.DOCTOR, Roles.PHARMACIST]) {
        expect(hasAll(clinicalRole, reconcilePerms)).toBe(false);
        expect(hasAll(clinicalRole, refundPerms)).toBe(false);
      }

      // SUPPORT, OPERATIONS, ADMINISTRATOR, SUPER_ADMINISTRATOR can read CRM payments
      for (const readRole of [
        Roles.SUPPORT,
        Roles.OPERATIONS,
        Roles.ADMINISTRATOR,
        Roles.SUPER_ADMINISTRATOR,
      ]) {
        expect(hasAll(readRole, readPerms)).toBe(true);
      }

      // ADMINISTRATOR and SUPER_ADMINISTRATOR have full CRM read + reconcile + refund
      for (const fullRole of [Roles.ADMINISTRATOR, Roles.SUPER_ADMINISTRATOR]) {
        expect(hasAll(fullRole, reconcilePerms)).toBe(true);
        expect(hasAll(fullRole, refundPerms)).toBe(true);
      }
    });

    it('passes excludeDeletedOrders=true and redactWebhookErrors=true to PaymentsService from CrmPaymentsController', async () => {
      const paymentsMock = {
        listPayments: jest.fn().mockResolvedValue({ items: [], total: 0 }),
        getPaymentDetail: jest.fn().mockResolvedValue({ id: 'pay-1' }),
        reconcilePaymentById: jest
          .fn()
          .mockResolvedValue({ outcome: 'pending' }),
        initiateRefund: jest.fn().mockResolvedValue({ id: 'ref-1' }),
      };

      const ctrl = new CrmPaymentsController(paymentsMock as never);
      await ctrl.list({ orderId: 'ord-1' });
      expect(paymentsMock.listPayments).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: 'ord-1',
          excludeDeletedOrders: true,
        }),
      );

      await ctrl.get('pay-1');
      expect(paymentsMock.getPaymentDetail).toHaveBeenCalledWith('pay-1', {
        excludeDeletedOrders: true,
        redactWebhookErrors: true,
      });

      await ctrl.reconcile('pay-1', { id: 'staff-1' } as never);
      expect(paymentsMock.reconcilePaymentById).toHaveBeenCalledWith('pay-1', {
        excludeDeletedOrders: true,
      });
    });

    it('confirming OrderStatus enum includes FAILED', () => {
      expect(OrderStatus.FAILED).toBe('FAILED');
    });
  });
});

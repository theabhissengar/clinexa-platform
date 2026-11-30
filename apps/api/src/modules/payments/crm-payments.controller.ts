import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { ErrorCodes } from '../../common/constants/error-codes';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Permissions } from '../rbac/constants/permissions';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import {
  InitiateRefundDto,
  ListPaymentsQueryDto,
  RECONCILE_OUTCOMES,
  type ReconcileOutcome,
  type ReconcilePaymentResponseDto,
} from './dto/payment.dto';
import { assertIdempotencyKey } from './money';
import { PaymentsService } from './payments.service';

const RECONCILE_OUTCOME_SET = new Set<string>(RECONCILE_OUTCOMES);

@ApiTags('crm-payments')
@ApiBearerAuth()
@Controller({ path: 'crm/payments', version: '1' })
export class CrmPaymentsController {
  private readonly logger = new Logger(CrmPaymentsController.name);

  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @RequirePermissions(Permissions.CRM_ACCESS_SHELL, Permissions.ORD_VIEW)
  @ApiOperation({
    summary: 'CRM payment list (excludes soft-deleted orders)',
  })
  list(@Query() query: ListPaymentsQueryDto) {
    return this.payments.listPayments({
      q: query.q,
      status: query.status ?? 'ALL',
      provider: query.provider,
      orderId: query.orderId,
      subscriptionId: query.subscriptionId,
      lifecycleState: query.lifecycleState ?? 'ALL',
      purpose: query.purpose ?? 'ALL',
      createdFrom: query.createdFrom,
      createdTo: query.createdTo,
      skip: query.skip ?? 0,
      take: query.take ?? 50,
      excludeDeletedOrders: true,
    });
  }

  @Get(':id')
  @RequirePermissions(Permissions.CRM_ACCESS_SHELL, Permissions.ORD_VIEW)
  @ApiOperation({
    summary:
      'CRM operational payment detail (excludes soft-deleted orders, redacts webhook lastError)',
  })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.getPaymentDetail(id, {
      excludeDeletedOrders: true,
      redactWebhookErrors: true,
    });
  }

  @Post(':id/refunds')
  @RequirePermissions(
    Permissions.CRM_ACCESS_SHELL,
    Permissions.PAY_INITIATE_REFUND,
  )
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'CRM refund assist (API-067) — same PaymentsService as Guardian',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Maps to Refund.idempotencyKey (globally unique). Clients prefix `{paymentId}:{uuid}`.',
  })
  refund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InitiateRefundDto,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.payments.initiateRefund({
      paymentId: id,
      amountCents: dto.amountCents,
      reason: dto.reason,
      actorUserId: user.id,
      idempotencyKey: assertIdempotencyKey(idempotencyKey),
    });
  }

  @Post(':id/reconcile')
  @RequirePermissions(Permissions.CRM_ACCESS_SHELL, Permissions.ORD_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'CRM staff payment reconcile — reuses PaymentsService.reconcilePaymentById',
  })
  async reconcile(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ReconcilePaymentResponseDto> {
    const result = await this.payments.reconcilePaymentById(id, {
      excludeDeletedOrders: true,
    });
    if (result.outcome === 'not_found') {
      throw new NotFoundException({
        code: ErrorCodes.RES_NOT_FOUND,
        message: 'Payment not found',
      });
    }
    if (
      result.outcome === 'error' ||
      !RECONCILE_OUTCOME_SET.has(result.outcome)
    ) {
      this.logger.warn(
        `crm staff reconcile paymentId=${result.paymentId} actor=${user.id} outcome=${result.outcome}`,
      );
      throw new InternalServerErrorException({
        code: ErrorCodes.SYS_UNEXPECTED,
        message: 'Reconciliation failed; retry later',
      });
    }
    return {
      paymentId: result.paymentId,
      outcome: result.outcome as ReconcileOutcome,
    };
  }
}

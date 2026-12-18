import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  OrderAddressKind,
  OrderAdjustmentKind,
  OrderStatus,
  OrderType,
  PaymentInitiator,
  PaymentLifecycleState,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  ProductLifecycleStatus,
  NoteVisibility,
  UserStatus,
} from '../../../generated/prisma';

import { ErrorCodes } from '../../common/constants/error-codes';
import { enrichNotesWithAuthors } from '../../common/utils/note-author.util';
import { isUuid } from '../../common/utils/search-query.util';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { assertSupportedCurrency } from '../payments/money';
import { OrderEditPolicyService } from './order-edit-policy.service';
import { OrderInventoryOrchestrator } from './order-inventory.orchestrator';
import { OrderLifecycleService } from './order-lifecycle.service';
import {
  NOOP_ORDER_SIDE_EFFECTS,
  type OrderSideEffectHooks,
} from './order-side-effects';
import { OrderSnapshotService } from './order-snapshot.service';
import { OrderTotalsService } from './order-totals.service';
import { PaymentsService } from '../payments/payments.service';
import { PricingEngineService } from '../promotions/pricing-engine.service';
import type {
  AddOrderAdjustmentInput,
  AddOrderNoteInput,
  AttachClinicalRefsInput,
  ClassDOrderInput,
  CreateOrderFromSnapshotsInput,
  CreateOrderInput,
  OrderAddressInput,
  OverrideOrderInput,
  RetryOrderPaymentInput,
  TransitionOrderInput,
  UpdateOrderFieldsInput,
} from './order.types';

type Tx = Prisma.TransactionClient;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  private sideEffects: OrderSideEffectHooks = NOOP_ORDER_SIDE_EFFECTS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly totals: OrderTotalsService,
    private readonly snapshots: OrderSnapshotService,
    private readonly editPolicy: OrderEditPolicyService,
    private readonly inventory: OrderInventoryOrchestrator,
    @Optional()
    @Inject(forwardRef(() => PricingEngineService))
    private readonly pricing?: PricingEngineService,
    @Optional()
    @Inject(forwardRef(() => PaymentsService))
    private readonly payments?: PaymentsService,
  ) {}

  /**
   * Wire P13f payment hooks (and optional observability onInventory).
   * Inventory mutations run in-txn via OrderInventoryOrchestrator (P13e).
   */
  setSideEffectHooks(hooks: OrderSideEffectHooks): void {
    this.sideEffects = { ...this.sideEffects, ...hooks };
  }

  async listOrders(params: {
    q?: string;
    status?: OrderStatus | 'ALL';
    orderType?: OrderType | 'ALL';
    patientUserId?: string;
    createdFrom?: string;
    createdTo?: string;
    skip?: number;
    take?: number;
    /** When true, include soft-deleted (Guardian admin). CRM default false. */
    includeDeleted?: boolean;
    /** ACTIVE = not archived; ARCHIVED = archived only; ALL = both. */
    archived?: 'ACTIVE' | 'ARCHIVED' | 'ALL';
  }) {
    const skip = params.skip ?? 0;
    const take = Math.min(params.take ?? 50, 100);
    const where = this.buildListWhere(params);

    const [items, total, statusCounts] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          orderType: true,
          patientUserId: true,
          customerFirstName: true,
          customerLastName: true,
          customerEmail: true,
          customerPhone: true,
          currency: true,
          totalCents: true,
          paymentStatusSummary: true,
          subscriptionId: true,
          requiresClinicalReview: true,
          isRxOrder: true,
          trackingNumber: true,
          shippedAt: true,
          archivedAt: true,
          deletedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.order.count({ where }),
      this.countByStatus(params.includeDeleted === true),
    ]);

    return { items, total, statusCounts };
  }

  async getOrderById(orderId: string, options?: { includeDeleted?: boolean }) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { orderBy: { createdAt: 'asc' } },
        addresses: true,
        adjustments: { orderBy: { createdAt: 'desc' } },
        patient: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            displayName: true,
            phone: true,
            status: true,
          },
        },
      },
    });

    if (
      !order ||
      (order.deletedAt != null && options?.includeDeleted !== true)
    ) {
      throw new NotFoundException({
        code: ErrorCodes.ORD_NOT_FOUND,
        message: 'Order not found',
      });
    }

    return {
      ...order,
      allowedNextStatuses: this.lifecycle.allowedNext(order.status),
      canCancel: this.lifecycle.isAllowed(order.status, OrderStatus.CANCELLED),
      canFulfill: this.lifecycle.isAllowed(order.status, OrderStatus.FULFILLED),
    };
  }

  async listOrderItems(orderId: string) {
    await this.requireActiveOrder(this.prisma, orderId);
    return this.prisma.orderItem.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async listNotes(orderId: string) {
    await this.requireActiveOrder(this.prisma, orderId);
    const notes = await this.prisma.orderNote.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return enrichNotesWithAuthors(this.prisma, notes);
  }

  async listStatusHistory(orderId: string) {
    await this.requireActiveOrder(this.prisma, orderId);
    return this.prisma.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async listActivity(orderId: string) {
    await this.requireActiveOrder(this.prisma, orderId);
    return this.prisma.orderActivity.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  private buildListWhere(params: {
    q?: string;
    status?: OrderStatus | 'ALL';
    orderType?: OrderType | 'ALL';
    patientUserId?: string;
    createdFrom?: string;
    createdTo?: string;
    includeDeleted?: boolean;
    archived?: 'ACTIVE' | 'ARCHIVED' | 'ALL';
  }): Prisma.OrderWhereInput {
    const createdAt: Prisma.DateTimeFilter = {};
    if (params.createdFrom) {
      createdAt.gte = new Date(params.createdFrom);
    }
    if (params.createdTo) {
      createdAt.lte = new Date(params.createdTo);
    }

    const archivedFilter =
      params.archived === 'ARCHIVED'
        ? { archivedAt: { not: null } }
        : params.archived === 'ALL'
          ? {}
          : params.archived === 'ACTIVE'
            ? { archivedAt: null }
            : {};

    const where: Prisma.OrderWhereInput = {
      ...(params.includeDeleted === true ? {} : { deletedAt: null }),
      ...archivedFilter,
      ...(params.status && params.status !== 'ALL'
        ? { status: params.status }
        : {}),
      ...(params.orderType && params.orderType !== 'ALL'
        ? { orderType: params.orderType }
        : {}),
      ...(params.patientUserId ? { patientUserId: params.patientUserId } : {}),
      ...(Object.keys(createdAt).length > 0 ? { createdAt } : {}),
      ...(params.q
        ? {
            OR: [
              ...(isUuid(params.q) ? [{ id: params.q }] : []),
              ...(isUuid(params.q) ? [{ subscriptionId: params.q }] : []),
              { orderNumber: { contains: params.q, mode: 'insensitive' } },
              { customerEmail: { contains: params.q, mode: 'insensitive' } },
              {
                customerFirstName: {
                  contains: params.q,
                  mode: 'insensitive',
                },
              },
              {
                customerLastName: { contains: params.q, mode: 'insensitive' },
              },
              { customerPhone: { contains: params.q, mode: 'insensitive' } },
              { trackingNumber: { contains: params.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    return where;
  }

  private async countByStatus(includeDeleted: boolean) {
    const rows = await this.prisma.order.groupBy({
      by: ['status'],
      where: includeDeleted ? undefined : { deletedAt: null },
      _count: { _all: true },
    });
    const counts: Record<string, number> = { ALL: 0 };
    for (const status of Object.values(OrderStatus)) {
      counts[status] = 0;
    }
    for (const row of rows) {
      counts[row.status] = row._count._all;
      counts.ALL += row._count._all;
    }
    return counts;
  }

  async createOrder(input: CreateOrderInput) {
    if (!input.lines?.length) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_ITEM,
        message: 'Order requires at least one line item',
      });
    }

    const initialStatus = input.initialStatus ?? OrderStatus.DRAFT;
    if (
      initialStatus !== OrderStatus.DRAFT &&
      initialStatus !== OrderStatus.PAYMENT_PENDING
    ) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_INVALID_FORMAT,
        message: 'initialStatus must be DRAFT or PAYMENT_PENDING',
      });
    }

    const idempotencyKey = input.idempotencyKey?.trim() || null;
    if (idempotencyKey) {
      const existing = await this.prisma.order.findUnique({
        where: { idempotencyKey },
        include: {
          items: true,
          addresses: true,
          statusHistory: true,
          activities: true,
        },
      });
      if (existing) {
        this.assertCheckoutIdempotencyReplay(existing, input);
        return existing;
      }
    }

    try {
      return await this.createOrderInTransaction(input, idempotencyKey);
    } catch (error) {
      if (
        idempotencyKey &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const raced = await this.prisma.order.findUnique({
          where: { idempotencyKey },
          include: {
            items: true,
            addresses: true,
            statusHistory: true,
            activities: true,
          },
        });
        if (raced) {
          this.assertCheckoutIdempotencyReplay(raced, input);
          return raced;
        }
      }
      throw error;
    }
  }

  private assertCheckoutIdempotencyReplay(
    existing: {
      patientUserId: string;
      idempotencyRequestHash: string | null;
    },
    input: CreateOrderInput,
  ): void {
    if (existing.patientUserId !== input.patientUserId) {
      throw new ConflictException({
        code: ErrorCodes.ORD_CONFLICT,
        message: 'Order idempotency key replay with mismatched body',
      });
    }
    const expectedHash = input.idempotencyRequestHash?.trim() || null;
    if (
      expectedHash &&
      existing.idempotencyRequestHash &&
      existing.idempotencyRequestHash !== expectedHash
    ) {
      throw new ConflictException({
        code: ErrorCodes.ORD_CONFLICT,
        message: 'Order idempotency key replay with mismatched body',
      });
    }
    if (expectedHash && !existing.idempotencyRequestHash) {
      // Legacy row without hash — treat as conflict if caller supplied a hash.
      throw new ConflictException({
        code: ErrorCodes.ORD_CONFLICT,
        message: 'Order idempotency key replay with mismatched body',
      });
    }
  }

  private async createOrderInTransaction(
    input: CreateOrderInput,
    idempotencyKey: string | null,
  ) {
    const initialStatus = input.initialStatus ?? OrderStatus.DRAFT;

    return this.prisma.$transaction(async (tx) => {
      if (idempotencyKey) {
        const raced = await tx.order.findUnique({
          where: { idempotencyKey },
          include: {
            items: true,
            addresses: true,
            statusHistory: true,
            activities: true,
          },
        });
        if (raced) {
          this.assertCheckoutIdempotencyReplay(raced, input);
          return raced;
        }
      }

      const user = await tx.user.findUnique({
        where: { id: input.patientUserId },
      });
      if (
        !user ||
        user.deletedAt != null ||
        user.status === UserStatus.DELETED
      ) {
        throw new NotFoundException({
          code: ErrorCodes.RES_NOT_FOUND,
          message: 'Patient user not found',
        });
      }

      const preparedLines = [];
      let isRxOrder = false;
      const currencies = new Set<string>();

      for (const line of input.lines) {
        if (!Number.isInteger(line.quantity) || line.quantity < 1) {
          throw new BadRequestException({
            code: ErrorCodes.ORD_INVALID_ITEM,
            message: 'Each line quantity must be an integer >= 1',
          });
        }

        const variant = await tx.productVariant.findUnique({
          where: { id: line.variantId },
          include: { product: { include: { categoryLinks: true } } },
        });
        if (
          !variant ||
          variant.deletedAt != null ||
          !variant.product ||
          variant.product.deletedAt != null
        ) {
          throw new BadRequestException({
            code: ErrorCodes.ORD_INVALID_ITEM,
            message: `Invalid product variant: ${line.variantId}`,
          });
        }

        if (input.requireStoreCatalog) {
          if (
            variant.product.lifecycleStatus !== ProductLifecycleStatus.PUBLISHED
          ) {
            throw new BadRequestException({
              code: ErrorCodes.ORD_INVALID_ITEM,
              message: `Product is not published: ${line.variantId}`,
            });
          }
          if (!variant.isFulfillable) {
            throw new BadRequestException({
              code: ErrorCodes.ORD_INVALID_ITEM,
              message: `Variant is not fulfillable: ${line.variantId}`,
            });
          }
          currencies.add(assertSupportedCurrency(variant.currency));
        }

        const catalog = this.snapshots.snapshotCatalogLine(
          variant.product,
          variant,
        );
        const lineTotals = this.totals.computeLine({
          unitPriceCents: catalog.unitPriceCents,
          salePriceCents: catalog.salePriceCents,
          quantity: line.quantity,
          discountCents: line.discountCents ?? 0,
          taxCents: line.taxCents ?? 0,
        });

        if (catalog.isRxEligible) {
          isRxOrder = true;
        }

        preparedLines.push({ catalog, lineTotals, variant, inputLine: line });
      }

      let orderTotals = this.totals.computeOrder({
        lines: preparedLines.map((p) => p.lineTotals),
        shippingTotalCents: input.shippingTotalCents ?? 0,
        discountTotalCents: input.discountTotalCents ?? 0,
        taxTotalCents: input.taxTotalCents ?? 0,
      });
      let appliedCouponId: string | null = null;
      let pricingSnapshotJson: Prisma.InputJsonValue | undefined;

      if (input.couponCode && !this.pricing) {
        throw new BadRequestException({
          code: ErrorCodes.SYS_UNEXPECTED,
          message: 'Promotions pricing is not available',
        });
      }
      if (this.pricing) {
        const priced = await this.pricing.evaluatePricing({
          couponCode: input.couponCode,
          patientUserId: user.id,
          shippingTotalCents: input.shippingTotalCents ?? 0,
          taxTotalCents: input.taxTotalCents ?? 0,
          lines: preparedLines.map((p) => ({
            variantId: p.catalog.variantId,
            productId: p.catalog.productId,
            categoryIds: (p.variant.product.categoryLinks ?? []).map(
              (link: { categoryId: string }) => link.categoryId,
            ),
            quantity: p.lineTotals.quantity,
            unitPriceCents: p.lineTotals.unitPriceCents,
            salePriceCents: p.lineTotals.salePriceCents,
            taxCents: p.lineTotals.taxCents,
            discountCents: input.couponCode
              ? 0
              : (p.inputLine.discountCents ?? 0),
          })),
        });
        appliedCouponId = priced.appliedCouponId;
        pricingSnapshotJson = priced.pricingSnapshot;
        orderTotals = this.totals.computeOrder({
          lines: preparedLines.map((p, index) => {
            const discountCents =
              priced.lineDiscounts[index]?.discountCents ?? 0;
            return this.totals.computeLine({
              unitPriceCents: p.lineTotals.unitPriceCents,
              salePriceCents: p.lineTotals.salePriceCents,
              quantity: p.lineTotals.quantity,
              discountCents,
              taxCents: p.lineTotals.taxCents,
            });
          }),
          shippingTotalCents: priced.orderTotals.shippingTotalCents,
          discountTotalCents: priced.orderTotals.discountTotalCents,
          taxTotalCents: priced.orderTotals.taxTotalCents,
        });
        preparedLines.forEach((p, index) => {
          const discountCents = priced.lineDiscounts[index]?.discountCents ?? 0;
          p.lineTotals = this.totals.computeLine({
            unitPriceCents: p.lineTotals.unitPriceCents,
            salePriceCents: p.lineTotals.salePriceCents,
            quantity: p.lineTotals.quantity,
            discountCents,
            taxCents: p.lineTotals.taxCents,
          });
        });
      }

      const customer = this.snapshots.snapshotCustomer(user, input.customer);
      const shipping = this.snapshots.snapshotAddress(
        OrderAddressKind.SHIPPING,
        input.shippingAddress,
      );
      const billing = this.snapshots.snapshotAddress(
        OrderAddressKind.BILLING,
        input.billingAddress,
      );

      if (!shipping.line1 || !shipping.city) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message: 'shippingAddress.line1 and city are required',
        });
      }
      if (!billing.line1 || !billing.city) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message: 'billingAddress.line1 and city are required',
        });
      }

      const orderNumber = await this.allocateOrderNumber(tx);
      const orderType = input.orderType ?? OrderType.ONE_TIME;
      const source = input.source ?? 'system';

      let currency: string;
      if (input.requireStoreCatalog) {
        if (currencies.size !== 1) {
          throw new BadRequestException({
            code: ErrorCodes.VAL_INVALID_FORMAT,
            message:
              currencies.size === 0
                ? 'currency is required'
                : 'All checkout lines must share one supported currency',
          });
        }
        currency = [...currencies][0];
      } else {
        currency = input.currency ?? 'USD';
      }

      const order = await tx.order.create({
        data: {
          orderNumber,
          patientUserId: user.id,
          status: initialStatus,
          orderType,
          subscriptionId: input.subscriptionId ?? null,
          idempotencyKey: idempotencyKey,
          idempotencyRequestHash: input.idempotencyRequestHash?.trim() || null,
          ...customer,
          currency,
          ...orderTotals,
          appliedCouponId,
          pricingSnapshotJson,
          requiresClinicalReview: isRxOrder,
          isRxOrder,
          items: {
            create: preparedLines.map(({ catalog, lineTotals }) => ({
              productId: catalog.productId,
              variantId: catalog.variantId,
              productName: catalog.productName,
              sku: catalog.sku,
              productType: catalog.productType,
              isRxEligible: catalog.isRxEligible,
              catalogMetadata: catalog.catalogMetadata as Prisma.InputJsonValue,
              quantity: lineTotals.quantity,
              unitPriceCents: lineTotals.unitPriceCents,
              salePriceCents: lineTotals.salePriceCents,
              taxCents: lineTotals.taxCents,
              discountCents: lineTotals.discountCents,
              lineSubtotalCents: lineTotals.lineSubtotalCents,
              lineTotalCents: lineTotals.lineTotalCents,
            })),
          },
          addresses: {
            create: [shipping, billing],
          },
          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: initialStatus,
              actorUserId: input.actorUserId ?? null,
              source,
              reason: 'order_created',
            },
          },
          activities: {
            create: {
              actorUserId: input.actorUserId ?? null,
              kind: 'order_created',
              summary: `Order ${orderNumber} created`,
              metadata: {
                status: initialStatus,
                lineCount: preparedLines.length,
              },
            },
          },
        },
        include: {
          items: true,
          addresses: true,
          statusHistory: true,
          activities: true,
        },
      });

      return order;
    });
  }

  /**
   * Create order from immutable snapshot lines (subscription renewal).
   * Does not re-price from live catalog. Honors idempotencyKey replay.
   */
  async createOrderFromSnapshots(
    input: CreateOrderFromSnapshotsInput,
    callerTx?: Tx,
  ) {
    if (!input.lines?.length) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_ITEM,
        message: 'Order requires at least one line item',
      });
    }
    if (!input.idempotencyKey?.trim()) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_MISSING_FIELD,
        message: 'idempotencyKey is required for snapshot order create',
      });
    }

    const db = callerTx ?? this.prisma;
    const existing = await db.order.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: {
        items: true,
        addresses: true,
        statusHistory: true,
        activities: true,
      },
    });
    if (existing) {
      const subMatches =
        input.subscriptionId == null ||
        existing.subscriptionId === input.subscriptionId;
      if (
        !subMatches ||
        existing.patientUserId !== input.patientUserId ||
        existing.orderType !== input.orderType
      ) {
        throw new ConflictException({
          code: ErrorCodes.ORD_CONFLICT,
          message: 'Order idempotency key replay with mismatched body',
        });
      }
      return existing;
    }

    const initialStatus = input.initialStatus ?? OrderStatus.PAYMENT_PENDING;
    if (
      initialStatus !== OrderStatus.DRAFT &&
      initialStatus !== OrderStatus.PAYMENT_PENDING
    ) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_INVALID_FORMAT,
        message: 'initialStatus must be DRAFT or PAYMENT_PENDING',
      });
    }

    const runInTx = async (tx: Tx) => {
      const raced = await tx.order.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: {
          items: true,
          addresses: true,
          statusHistory: true,
          activities: true,
        },
      });
      if (raced) {
        return raced;
      }

      const user = await tx.user.findUnique({
        where: { id: input.patientUserId },
      });
      if (
        !user ||
        user.deletedAt != null ||
        user.status === UserStatus.DELETED
      ) {
        throw new NotFoundException({
          code: ErrorCodes.RES_NOT_FOUND,
          message: 'Patient user not found',
        });
      }

      // Ensure catalog FKs still exist (Restrict); prices come from snapshots.
      for (const line of input.lines) {
        if (!Number.isInteger(line.quantity) || line.quantity < 1) {
          throw new BadRequestException({
            code: ErrorCodes.ORD_INVALID_ITEM,
            message: 'Each line quantity must be an integer >= 1',
          });
        }
        const variant = await tx.productVariant.findUnique({
          where: { id: line.variantId },
          include: { product: true },
        });
        if (
          !variant ||
          variant.deletedAt != null ||
          !variant.product ||
          variant.product.deletedAt != null ||
          variant.productId !== line.productId
        ) {
          throw new BadRequestException({
            code: ErrorCodes.ORD_INVALID_ITEM,
            message: `Invalid product variant for snapshot line: ${line.variantId}`,
          });
        }
      }

      const preparedLines = input.lines.map((line) => {
        const lineTotals = this.totals.computeLine({
          unitPriceCents: line.unitPriceCents,
          salePriceCents: line.salePriceCents,
          quantity: line.quantity,
          discountCents: line.discountCents ?? 0,
          taxCents: line.taxCents ?? 0,
        });
        return { line, lineTotals };
      });

      const isRxOrder = input.lines.some((l) => l.isRxEligible);
      const orderTotals = this.totals.computeOrder({
        lines: preparedLines.map((p) => p.lineTotals),
        shippingTotalCents: input.shippingTotalCents ?? 0,
        discountTotalCents: input.discountTotalCents ?? 0,
        taxTotalCents: input.taxTotalCents ?? 0,
      });

      const customer = this.snapshots.snapshotCustomer(user, input.customer);
      const shipping = this.snapshots.snapshotAddress(
        OrderAddressKind.SHIPPING,
        input.shippingAddress,
      );
      const billing = this.snapshots.snapshotAddress(
        OrderAddressKind.BILLING,
        input.billingAddress,
      );

      if (!shipping.line1 || !shipping.city) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message: 'shippingAddress.line1 and city are required',
        });
      }
      if (!billing.line1 || !billing.city) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message: 'billingAddress.line1 and city are required',
        });
      }

      const orderNumber = await this.allocateOrderNumber(tx);
      const source = input.source ?? 'system';

      try {
        return await tx.order.create({
          data: {
            orderNumber,
            patientUserId: user.id,
            status: initialStatus,
            orderType: input.orderType,
            subscriptionId: input.subscriptionId ?? null,
            idempotencyKey: input.idempotencyKey,
            ...customer,
            currency: input.currency ?? input.lines[0]?.currency ?? 'USD',
            ...orderTotals,
            requiresClinicalReview: isRxOrder,
            isRxOrder,
            items: {
              create: preparedLines.map(({ line, lineTotals }) => ({
                productId: line.productId,
                variantId: line.variantId,
                productName: line.productName,
                sku: line.sku,
                productType: line.productType,
                isRxEligible: line.isRxEligible,
                catalogMetadata: line.catalogMetadata ?? {},
                quantity: lineTotals.quantity,
                unitPriceCents: lineTotals.unitPriceCents,
                salePriceCents: lineTotals.salePriceCents,
                taxCents: lineTotals.taxCents,
                discountCents: lineTotals.discountCents,
                lineSubtotalCents: lineTotals.lineSubtotalCents,
                lineTotalCents: lineTotals.lineTotalCents,
              })),
            },
            addresses: {
              create: [shipping, billing],
            },
            statusHistory: {
              create: {
                fromStatus: null,
                toStatus: initialStatus,
                actorUserId: input.actorUserId ?? null,
                source,
                reason:
                  input.orderType === OrderType.SUBSCRIPTION_INITIAL
                    ? 'initial_order_created'
                    : 'renewal_order_created',
              },
            },
            activities: {
              create: {
                actorUserId: input.actorUserId ?? null,
                kind: 'order_created',
                summary: `Order ${orderNumber} created from snapshots`,
                metadata: {
                  status: initialStatus,
                  lineCount: preparedLines.length,
                  idempotencyKey: input.idempotencyKey,
                },
              },
            },
          },
          include: {
            items: true,
            addresses: true,
            statusHistory: true,
            activities: true,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const again = await tx.order.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            include: {
              items: true,
              addresses: true,
              statusHistory: true,
              activities: true,
            },
          });
          if (again) {
            return again;
          }
        }
        throw error;
      }
    };

    return callerTx
      ? runInTx(callerTx)
      : this.prisma.$transaction((tx) => runInTx(tx));
  }

  async linkOrderToSubscription(
    orderId: string,
    subscriptionId: string,
    callerTx?: Tx,
  ): Promise<void> {
    const client = callerTx ?? this.prisma;
    await client.order.update({
      where: { id: orderId },
      data: {
        subscriptionId,
        orderType: OrderType.SUBSCRIPTION_INITIAL,
      },
    });
  }

  async recordPaymentRefs(input: {
    orderId: string;
    paymentId: string;
    paymentStatusSummary: string;
    paymentIntentId?: string | null;
  }) {
    await this.prisma.order.update({
      where: { id: input.orderId },
      data: {
        latestPaymentId: input.paymentId,
        paymentStatusSummary: input.paymentStatusSummary,
        ...(input.paymentIntentId !== undefined
          ? { paymentIntentId: input.paymentIntentId }
          : {}),
      },
    });
  }

  /**
   * Idempotent order refund total + activity ensure.
   * Actor comes from Refund.actorUserId (async-safe); never from HTTP/worker identity.
   * Automatically transitions Order.status -> REFUNDED ONLY when all captured
   * refundable funds across all Order payments are confirmed refunded.
   */
  async recordRefundedTotal(input: {
    orderId: string;
    refundedTotalCents: number;
    paymentId: string;
    refundId: string;
    allCapturedFullyRefunded?: boolean;
    paymentStatusSummary?: string;
  }) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: input.refundId },
      select: { actorUserId: true },
    });
    const actorUserId = refund?.actorUserId ?? null;

    await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: input.orderId },
      });
      await tx.order.update({
        where: { id: input.orderId },
        data: {
          refundedTotalCents: input.refundedTotalCents,
          ...(input.paymentStatusSummary
            ? { paymentStatusSummary: input.paymentStatusSummary }
            : {}),
        },
      });

      const existing = await tx.orderActivity.findMany({
        where: {
          orderId: input.orderId,
          kind: 'payment_refunded',
        },
        select: { id: true, metadata: true },
      });
      const alreadyRecorded = existing.some((row) => {
        const meta = row.metadata;
        return (
          meta !== null &&
          typeof meta === 'object' &&
          !Array.isArray(meta) &&
          (meta as Record<string, unknown>).refundId === input.refundId
        );
      });
      if (!alreadyRecorded) {
        await tx.orderActivity.create({
          data: {
            orderId: input.orderId,
            actorUserId,
            kind: 'payment_refunded',
            summary: 'Payment refund recorded',
            metadata: {
              paymentId: input.paymentId,
              refundId: input.refundId,
              refundedTotalCents: input.refundedTotalCents,
              actorUserId,
            },
          },
        });
      }

      if (
        input.allCapturedFullyRefunded === true &&
        order &&
        order.deletedAt == null &&
        order.status !== OrderStatus.REFUNDED
      ) {
        const fromStatus = order.status;
        const cas = await tx.order.updateMany({
          where: { id: order.id, status: fromStatus, deletedAt: null },
          data: {
            status: OrderStatus.REFUNDED,
            paymentStatusSummary: 'refunded',
          },
        });
        if (cas.count === 1) {
          await tx.orderStatusHistory.create({
            data: {
              orderId: order.id,
              fromStatus,
              toStatus: OrderStatus.REFUNDED,
              actorUserId,
              source: 'payment',
              reason: 'full_refund_confirmed',
              metadata: {
                paymentId: input.paymentId,
                refundId: input.refundId,
                refundedTotalCents: input.refundedTotalCents,
              },
            },
          });
          await tx.orderActivity.create({
            data: {
              orderId: order.id,
              actorUserId,
              kind: 'status_transition',
              summary: `${fromStatus} → ${OrderStatus.REFUNDED}`,
              metadata: {
                fromStatus,
                toStatus: OrderStatus.REFUNDED,
                source: 'payment',
                refundId: input.refundId,
              },
            },
          });
          const invIntent = this.lifecycle.inventoryHookForTransition(
            fromStatus,
            OrderStatus.REFUNDED,
          );
          if (invIntent) {
            await this.inventory.applyTransitionIntent(
              invIntent,
              order.id,
              actorUserId ?? undefined,
              tx,
            );
          }
        }
      }
    });
  }

  async recordCouponRedemptionFailure(input: {
    orderId: string;
    couponId: string;
    paymentId: string;
    errorCode: string;
  }) {
    await this.prisma.orderActivity.create({
      data: {
        orderId: input.orderId,
        kind: 'coupon_redemption_failed',
        summary: 'Coupon redemption could not be recorded after capture',
        metadata: {
          couponId: input.couponId,
          paymentId: input.paymentId,
          errorCode: input.errorCode,
        },
      },
    });
  }

  /**
   * Re-authorize a PAYMENT_PENDING order with a new payment method.
   * Advances only on confirmed authorization (not ACTION_REQUIRED).
   */
  async retryOrderAuthorization(input: RetryOrderPaymentInput) {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
    });
    if (!order || order.deletedAt != null) {
      throw new NotFoundException({
        code: ErrorCodes.ORD_NOT_FOUND,
        message: 'Order not found',
      });
    }
    if (order.status !== OrderStatus.PAYMENT_PENDING) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message: 'Payment retry is only allowed for PAYMENT_PENDING orders',
      });
    }
    if (!this.payments) {
      throw new BadRequestException({
        code: ErrorCodes.SYS_UNEXPECTED,
        message: 'Payments is not available',
      });
    }

    const purpose =
      order.orderType === OrderType.SUBSCRIPTION_RENEWAL
        ? PaymentPurpose.RENEWAL
        : PaymentPurpose.CHECKOUT;

    const auth = await this.payments.authorizeForOrder({
      orderId: order.id,
      subscriptionId: order.subscriptionId,
      paymentMethodId: input.paymentMethodId,
      amountCents: order.totalCents,
      currency: order.currency,
      purpose,
      initiator: PaymentInitiator.STAFF_RETRY,
      idempotencyKey: input.idempotencyKey,
    });

    const advanced = await this.advanceAfterConfirmedAuthorization({
      order,
      auth,
      actorUserId: input.actorUserId ?? null,
      source: input.source,
      reasonPrefix: 'payment_retry',
      voidOnInventoryFailure: order.orderType === OrderType.ONE_TIME,
    });
    return advanced;
  }

  /**
   * Advance order after confirmed auth success. Does not advance on
   * ACTION_REQUIRED / pending / failed. On ONE_TIME inventory failure after
   * auth, voids (or refunds if already captured) so the payment is not stuck.
   */
  async advanceAfterConfirmedAuthorization(input: {
    order: {
      id: string;
      status: OrderStatus;
      isRxOrder: boolean;
      totalCents: number;
      orderType: OrderType;
      subscriptionId: string | null;
    };
    auth: {
      paymentId: string | null;
      status: PaymentStatus;
      lifecycleState: PaymentLifecycleState;
      requiresAction?: boolean;
    };
    actorUserId: string | null;
    source: string;
    reasonPrefix: string;
    voidOnInventoryFailure: boolean;
  }) {
    const { order, auth } = input;
    if (
      auth.status === PaymentStatus.FAILED ||
      auth.lifecycleState === PaymentLifecycleState.AUTHORIZATION_FAILED ||
      auth.requiresAction === true ||
      auth.lifecycleState === PaymentLifecycleState.PENDING_AUTHORIZATION
    ) {
      return { order, auth, transitioned: false as const };
    }

    if (
      auth.lifecycleState !== PaymentLifecycleState.AUTHORIZED &&
      auth.lifecycleState !== PaymentLifecycleState.CAPTURED
    ) {
      return { order, auth, transitioned: false as const };
    }

    if (!this.payments) {
      throw new BadRequestException({
        code: ErrorCodes.SYS_UNEXPECTED,
        message: 'Payments is not available',
      });
    }

    const tryTransition = async (
      toStatus: OrderStatus,
      reason: string,
    ): Promise<
      | {
          order: Awaited<ReturnType<OrdersService['transitionOrder']>>;
          ok: true;
        }
      | { ok: false; error: unknown }
    > => {
      try {
        const transitioned = await this.transitionOrder({
          orderId: order.id,
          toStatus,
          actorUserId: input.actorUserId,
          source: input.source,
          reason,
          expectedStatus: OrderStatus.PAYMENT_PENDING,
        });
        return { order: transitioned, ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    };

    const recoverMoneyAfterAdvanceFailure = async () => {
      if (!input.voidOnInventoryFailure || !this.payments) {
        return;
      }
      await this.payments.voidOrRefundForOrder({
        orderId: order.id,
        reason: 'checkout_advance_inventory_or_transition_failed',
        idempotencyKey: `void_refund_advance_fail:${order.id}:${auth.paymentId ?? 'zero'}`,
      });
    };

    if (order.isRxOrder || order.totalCents === 0) {
      if (order.status !== OrderStatus.PAYMENT_PENDING) {
        return { order, auth, transitioned: false as const };
      }
      const result = await tryTransition(
        order.isRxOrder
          ? OrderStatus.AWAITING_CLINICAL_REVIEW
          : OrderStatus.AWAITING_FULFILLMENT,
        `${input.reasonPrefix}_authorized`,
      );
      if (!result.ok) {
        await recoverMoneyAfterAdvanceFailure();
        throw result.error;
      }
      return { order: result.order, auth, transitioned: true as const };
    }

    if (auth.lifecycleState === PaymentLifecycleState.AUTHORIZED) {
      if (!auth.paymentId) {
        return { order, auth, transitioned: false as const };
      }
      const capture = await this.payments.capturePayment({
        paymentId: auth.paymentId,
        idempotencyKey: `capture:${order.id}:${auth.paymentId}`,
      });
      if (capture.lifecycleState !== PaymentLifecycleState.CAPTURED) {
        return { order, auth, capture, transitioned: false as const };
      }
    }

    if (order.status !== OrderStatus.PAYMENT_PENDING) {
      return { order, auth, transitioned: false as const };
    }

    const result = await tryTransition(
      OrderStatus.AWAITING_FULFILLMENT,
      `${input.reasonPrefix}_captured`,
    );
    if (!result.ok) {
      await recoverMoneyAfterAdvanceFailure();
      throw result.error;
    }
    return { order: result.order, auth, transitioned: true as const };
  }

  /**
   * Retry capture for an uncaptured positive-total order (clinical AF resume).
   * Does not re-run clinical approval. Throws if capture does not complete.
   */
  async retryUncapturedPaymentCapture(orderId: string): Promise<void> {
    if (!this.payments) {
      return;
    }
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { totalCents: true },
    });
    if (!order || order.totalCents === 0) {
      return;
    }
    if (typeof this.payments.getOrderPaymentSummary === 'function') {
      const summary = await this.payments.getOrderPaymentSummary(orderId);
      if (summary.totalCapturedCents >= order.totalCents) {
        return;
      }
    } else {
      const lifecycle =
        await this.payments.getLatestPaymentLifecycleForOrder(orderId);
      if (lifecycle === PaymentLifecycleState.CAPTURED) {
        return;
      }
    }
    await this.payments.handleOrderPaymentHook('capture_required', orderId);
  }

  /**
   * Resolve SHIPPING+BILLING from the latest order for a subscription (read-only).
   */
  async getLatestSubscriptionOrderAddresses(subscriptionId: string): Promise<{
    shipping: OrderAddressInput;
    billing: OrderAddressInput;
  } | null> {
    const order = await this.prisma.order.findFirst({
      where: {
        subscriptionId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      include: { addresses: true },
    });
    if (!order) {
      return null;
    }
    const shipping = order.addresses.find(
      (a) => a.kind === OrderAddressKind.SHIPPING,
    );
    const billing = order.addresses.find(
      (a) => a.kind === OrderAddressKind.BILLING,
    );
    if (
      !shipping ||
      !billing ||
      !shipping.line1?.trim() ||
      !shipping.city?.trim() ||
      !billing.line1?.trim() ||
      !billing.city?.trim()
    ) {
      return null;
    }
    return {
      shipping: {
        fullName: shipping.fullName,
        line1: shipping.line1,
        line2: shipping.line2,
        city: shipping.city,
        region: shipping.region,
        postalCode: shipping.postalCode,
        country: shipping.country,
        phone: shipping.phone,
      },
      billing: {
        fullName: billing.fullName,
        line1: billing.line1,
        line2: billing.line2,
        city: billing.city,
        region: billing.region,
        postalCode: billing.postalCode,
        country: billing.country,
        phone: billing.phone,
      },
    };
  }

  /**
   * Persist opaque clinical correlation refs only (P14g).
   * Does not create Consultation / QST / Prescription records.
   */
  async attachClinicalRefs(input: AttachClinicalRefsInput) {
    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const data: Prisma.OrderUpdateInput = {};
      if (input.consultationId !== undefined) {
        data.consultationId = input.consultationId;
      }
      if (input.prescriptionId !== undefined) {
        data.prescriptionId = input.prescriptionId;
      }
      if (input.questionnaireResponseId !== undefined) {
        data.questionnaireResponseId = input.questionnaireResponseId;
      }
      if (input.questionnaireVersionId !== undefined) {
        data.questionnaireVersionId = input.questionnaireVersionId;
      }
      if (Object.keys(data).length === 0) {
        return order;
      }
      const updated = await tx.order.update({
        where: { id: order.id },
        data,
      });
      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'clinical_refs_attached',
          summary: 'Opaque clinical refs updated',
          metadata: {
            source: input.source ?? 'clinical',
            consultationId: input.consultationId ?? null,
            prescriptionId: input.prescriptionId ?? null,
            questionnaireResponseId: input.questionnaireResponseId ?? null,
            questionnaireVersionId: input.questionnaireVersionId ?? null,
          },
        },
      });
      return updated;
    });
  }

  async findByConsultationId(consultationId: string) {
    const order = await this.prisma.order.findFirst({
      where: { consultationId, deletedAt: null },
    });
    if (!order) {
      throw new NotFoundException({
        code: ErrorCodes.ORD_NOT_FOUND,
        message: 'Order not found for consultation reference',
      });
    }
    return order;
  }

  async transitionOrder(input: TransitionOrderInput) {
    // Pre-transaction validation & capture-before-commit so payment provider calls
    // complete and confirm CAPTURED before committing AWAITING_FULFILLMENT.
    let capturedBeforeCommit = false;
    const preOrder =
      this.prisma.order && typeof this.prisma.order.findUnique === 'function'
        ? await this.prisma.order.findUnique({ where: { id: input.orderId } })
        : null;

    if (preOrder) {
      if (preOrder.deletedAt != null) {
        throw new NotFoundException({
          code: ErrorCodes.ORD_NOT_FOUND,
          message: 'Order not found',
        });
      }
      const preCurrent = preOrder.status;
      const preExpected = input.expectedStatus ?? preCurrent;
      if (preCurrent !== preExpected) {
        throw new ConflictException({
          code: ErrorCodes.ORD_CONFLICT,
          message: `Order status conflict: expected ${preExpected}, actual ${preCurrent}`,
        });
      }
      this.assertTransitionDomainGuards(preOrder, preCurrent, input);

      if (
        input.toStatus === OrderStatus.FAILED &&
        preCurrent !== OrderStatus.FAILED &&
        this.payments &&
        preOrder.totalCents > 0
      ) {
        await this.assertNoCapturedOrAmbiguousFundsForFailed(preOrder.id);
      }

      if (
        input.toStatus === OrderStatus.AWAITING_FULFILLMENT &&
        preCurrent !== OrderStatus.AWAITING_FULFILLMENT &&
        preOrder.totalCents > 0 &&
        this.payments
      ) {
        await this.payments.handleOrderPaymentHook(
          'capture_required',
          preOrder.id,
        );
        capturedBeforeCommit = true;
      }

      if (
        input.toStatus === OrderStatus.FULFILLED &&
        preCurrent !== OrderStatus.FULFILLED &&
        preOrder.totalCents > 0 &&
        this.payments
      ) {
        await this.assertOrderCapturedForFulfillment(
          preOrder.id,
          preOrder.totalCents,
        );
      }
    }

    const { result, fromStatus, toStatus } = await this.prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: input.orderId },
        });
        if (!order || order.deletedAt != null) {
          throw new NotFoundException({
            code: ErrorCodes.ORD_NOT_FOUND,
            message: 'Order not found',
          });
        }

        const current = order.status;
        if (current === input.toStatus) {
          return {
            result: order,
            fromStatus: current,
            toStatus: current,
          };
        }

        const expected = input.expectedStatus ?? current;
        if (current !== expected) {
          if (capturedBeforeCommit) {
            this.logger.warn(
              `captured_on_concurrent_transition_conflict orderId=${order.id} expected=${expected} actual=${current}`,
            );
          }
          throw new ConflictException({
            code: ErrorCodes.ORD_CONFLICT,
            message: `Order status conflict: expected ${expected}, actual ${current}`,
          });
        }

        this.assertTransitionDomainGuards(order, current, input);

        // Fallback payment guards when preOrder was skipped (unit-test tx mocks).
        if (!preOrder && this.payments && order.totalCents > 0) {
          if (input.toStatus === OrderStatus.FAILED) {
            await this.assertNoCapturedOrAmbiguousFundsForFailed(order.id);
          }
          if (input.toStatus === OrderStatus.FULFILLED) {
            await this.assertOrderCapturedForFulfillment(
              order.id,
              order.totalCents,
            );
          }
        }

        const updated = await tx.order.updateMany({
          where: { id: order.id, status: current, deletedAt: null },
          data: {
            status: input.toStatus,
            ...(capturedBeforeCommit
              ? { paymentStatusSummary: 'authorized_or_captured' }
              : {}),
          },
        });
        if (updated.count !== 1) {
          const concurrent = await tx.order.findUnique({
            where: { id: order.id },
            include: { statusHistory: { orderBy: { createdAt: 'asc' } } },
          });
          if (concurrent && concurrent.status === input.toStatus) {
            return {
              result: concurrent,
              fromStatus: concurrent.status,
              toStatus: concurrent.status,
            };
          }
          if (capturedBeforeCommit) {
            this.logger.warn(
              `captured_on_concurrent_transition_conflict orderId=${order.id} actual=${concurrent?.status ?? 'missing'}`,
            );
          }
          throw new ConflictException({
            code: ErrorCodes.ORD_CONFLICT,
            message: 'Order was modified concurrently; transition aborted',
          });
        }

        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: current,
            toStatus: input.toStatus,
            actorUserId: input.actorUserId ?? null,
            source: input.source,
            reason: input.reason ?? null,
            metadata: (input.metadata ?? undefined) as
              Prisma.InputJsonValue | undefined,
          },
        });

        await tx.orderActivity.create({
          data: {
            orderId: order.id,
            actorUserId: input.actorUserId ?? null,
            kind: 'status_transition',
            summary: `${current} → ${input.toStatus}`,
            metadata: {
              fromStatus: current,
              toStatus: input.toStatus,
              source: input.source,
            },
          },
        });

        const invIntent = this.lifecycle.inventoryHookForTransition(
          current,
          input.toStatus,
        );
        if (invIntent) {
          await this.inventory.applyTransitionIntent(
            invIntent,
            order.id,
            input.actorUserId ?? undefined,
            tx,
          );
        }

        const next = await tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: { statusHistory: { orderBy: { createdAt: 'asc' } } },
        });

        return {
          result: next,
          fromStatus: current,
          toStatus: input.toStatus,
        };
      },
    );

    if (fromStatus !== toStatus) {
      const inv = this.lifecycle.inventoryHookForTransition(
        fromStatus,
        toStatus,
      );
      const pay = this.lifecycle.paymentHookForTransition(fromStatus, toStatus);
      // Optional observability hook — mutations already ran in-txn (P13e).
      if (inv && this.sideEffects.onInventory) {
        await this.sideEffects.onInventory(inv, result.id);
      }
      if (
        pay &&
        this.sideEffects.onPayment &&
        !(capturedBeforeCommit && pay === 'capture_required')
      ) {
        await this.sideEffects.onPayment(pay, result.id);
      }
      // P14g: mint/attach opaque consultationId via Clinical adapter (not Orders SoT).
      if (
        toStatus === OrderStatus.AWAITING_CLINICAL_REVIEW &&
        this.sideEffects.onEnteredClinicalReview
      ) {
        await this.sideEffects.onEnteredClinicalReview(result.id);
      }
      if (this.sideEffects.onStatusTransition) {
        await this.sideEffects.onStatusTransition({
          orderId: result.id,
          fromStatus,
          toStatus,
          orderType: result.orderType,
          subscriptionId: result.subscriptionId,
        });
      }
    }

    return result;
  }

  private assertTransitionDomainGuards(
    order: {
      isRxOrder: boolean;
      shippedAt: Date | null;
      trackingNumber: string | null;
    },
    current: OrderStatus,
    input: TransitionOrderInput,
  ): void {
    // P14g: clinical approve/decline only via Clinical decision path (source=clinical).
    if (
      (input.toStatus === OrderStatus.CLINICAL_APPROVED ||
        input.toStatus === OrderStatus.CLINICAL_DECLINED) &&
      input.source !== 'clinical'
    ) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message:
          'Clinical approve/decline requires the Clinical decision path (source=clinical)',
      });
    }

    if (input.toStatus === OrderStatus.REFUNDED) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message:
          'REFUNDED status cannot be set manually; it is applied automatically after confirmed full refund',
      });
    }

    this.lifecycle.assertTransition(current, input.toStatus);

    if (
      order.isRxOrder &&
      input.toStatus === OrderStatus.AWAITING_FULFILLMENT &&
      current !== OrderStatus.CLINICAL_APPROVED &&
      current !== OrderStatus.AWAITING_FULFILLMENT
    ) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message:
          'Rx order requires clinical approval before entering Processing',
      });
    }

    if (
      current === OrderStatus.FULFILLED &&
      input.toStatus === OrderStatus.CANCELLED
    ) {
      const isDispatched = Boolean(
        order.shippedAt ||
        (order.trackingNumber && order.trackingNumber.trim()),
      );
      if (isDispatched) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_CANCEL_AFTER_DISPATCH_FORBIDDEN,
          message:
            'Dispatched orders cannot be cancelled; use Refund Order instead',
        });
      }
    }

    if (
      input.toStatus === OrderStatus.FAILED &&
      current !== OrderStatus.FAILED
    ) {
      const trimmedReason = input.reason?.trim() ?? '';
      if (trimmedReason.length < 3) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message:
            'A reason (at least 3 characters) is required to mark an order Failed',
        });
      }
    }
  }

  private async assertNoCapturedOrAmbiguousFundsForFailed(
    orderId: string,
  ): Promise<void> {
    if (!this.payments) {
      return;
    }
    if (typeof this.payments.getOrderPaymentSummary === 'function') {
      const summary = await this.payments.getOrderPaymentSummary(orderId);
      if (summary.hasAmbiguousCapture) {
        throw new ConflictException({
          code: ErrorCodes.PAY_PROVIDER_UNAVAILABLE,
          message:
            'capture_outcome_ambiguous: reconcile pending capture before marking order Failed',
        });
      }
      if (summary.hasCapturedFunds || summary.hasPendingRefund) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_INVALID_TRANSITION,
          message:
            'Cannot mark an order with captured or refunding funds as Failed; use Refund Order instead',
        });
      }
      return;
    }
    const lifecycle =
      await this.payments.getLatestPaymentLifecycleForOrder(orderId);
    if (lifecycle === PaymentLifecycleState.CAPTURE_PENDING) {
      throw new ConflictException({
        code: ErrorCodes.PAY_PROVIDER_UNAVAILABLE,
        message:
          'capture_outcome_ambiguous: reconcile pending capture before marking order Failed',
      });
    }
    if (
      lifecycle === PaymentLifecycleState.CAPTURED ||
      lifecycle === PaymentLifecycleState.REFUND_PENDING ||
      lifecycle === PaymentLifecycleState.REFUNDED
    ) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message:
          'Cannot mark an order with captured or refunding funds as Failed; use Refund Order instead',
      });
    }
  }

  private async assertOrderCapturedForFulfillment(
    orderId: string,
    totalCents: number,
  ): Promise<void> {
    if (!this.payments) {
      return;
    }
    if (typeof this.payments.getOrderPaymentSummary === 'function') {
      const summary = await this.payments.getOrderPaymentSummary(orderId);
      if (summary.totalCapturedCents < totalCents) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_INVALID_TRANSITION,
          message: 'Order requires captured payment before fulfillment',
        });
      }
      return;
    }
    const lifecycle =
      await this.payments.getLatestPaymentLifecycleForOrder(orderId);
    if (lifecycle !== PaymentLifecycleState.CAPTURED) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message: 'Order requires captured payment before fulfillment',
      });
    }
  }

  async updateOrderFields(input: UpdateOrderFieldsInput) {
    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const data: Prisma.OrderUpdateInput = {};

      if (input.trackingNumber !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'trackingNumber',
        );
        data.trackingNumber = input.trackingNumber;
      }
      if (input.carrier !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'carrier',
        );
        data.carrier = input.carrier;
      }
      if (input.shippedAt !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'shippedAt',
        );
        data.shippedAt = input.shippedAt;
      }
      if (input.adminTags !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'adminTags',
        );
        data.adminTags = input.adminTags as Prisma.InputJsonValue;
      }
      if (input.reconciliationFlags !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'reconciliationFlags',
        );
        data.reconciliationFlags =
          input.reconciliationFlags as Prisma.InputJsonValue;
      }

      if (input.patientUserId !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'patientUserId',
        );
        const patient = await tx.user.findUnique({
          where: { id: input.patientUserId },
          select: { id: true, deletedAt: true },
        });
        if (!patient || patient.deletedAt != null) {
          throw new BadRequestException({
            code: ErrorCodes.RES_NOT_FOUND,
            message: 'Patient user not found',
          });
        }
        data.patient = { connect: { id: input.patientUserId } };
      }

      if (input.shippingAddress !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'shippingAddress',
        );
        const snapshot = this.snapshots.snapshotAddress(
          OrderAddressKind.SHIPPING,
          input.shippingAddress,
        );
        await tx.orderAddress.upsert({
          where: {
            orderId_kind: {
              orderId: order.id,
              kind: OrderAddressKind.SHIPPING,
            },
          },
          create: { orderId: order.id, ...snapshot },
          update: snapshot,
        });
      }

      if (input.billingAddress !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'billingAddress',
        );
        const snapshot = this.snapshots.snapshotAddress(
          OrderAddressKind.BILLING,
          input.billingAddress,
        );
        await tx.orderAddress.upsert({
          where: {
            orderId_kind: {
              orderId: order.id,
              kind: OrderAddressKind.BILLING,
            },
          },
          create: { orderId: order.id, ...snapshot },
          update: snapshot,
        });
      }

      if (input.shippingPhone !== undefined) {
        this.editPolicy.assertFieldAllowed(
          input.context,
          order.status,
          'shippingPhone',
        );
        await tx.orderAddress.update({
          where: {
            orderId_kind: {
              orderId: order.id,
              kind: OrderAddressKind.SHIPPING,
            },
          },
          data: { phone: input.shippingPhone },
        });
      }

      if (
        Object.keys(data).length === 0 &&
        input.shippingPhone === undefined &&
        input.shippingAddress === undefined &&
        input.billingAddress === undefined
      ) {
        throw new BadRequestException({
          code: ErrorCodes.VAL_MISSING_FIELD,
          message: 'No editable fields provided',
        });
      }

      const updated =
        Object.keys(data).length > 0
          ? await tx.order.update({
              where: { id: order.id },
              data,
              include: { addresses: true },
            })
          : await tx.order.findUniqueOrThrow({
              where: { id: order.id },
              include: { addresses: true },
            });

      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'order_updated',
          summary: 'Order fields updated',
          metadata: {
            context: input.context,
            fields: Object.keys({
              ...data,
              ...(input.shippingPhone !== undefined
                ? { shippingPhone: true }
                : {}),
            }),
          },
        },
      });

      return updated;
    });
  }

  async addNote(input: AddOrderNoteInput) {
    const body = input.body?.trim();
    if (!body) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_MISSING_FIELD,
        message: 'Note body is required',
      });
    }

    const visibility = input.visibility ?? NoteVisibility.PRIVATE;
    const note = await this.prisma.$transaction(async (tx) => {
      await this.requireActiveOrder(tx, input.orderId);
      const created = await tx.orderNote.create({
        data: {
          orderId: input.orderId,
          authorUserId: input.authorUserId,
          body,
          visibility,
        },
      });
      await tx.orderActivity.create({
        data: {
          orderId: input.orderId,
          actorUserId: input.authorUserId,
          kind: 'note_added',
          summary:
            visibility === NoteVisibility.USER_VISIBLE
              ? 'User-visible note added'
              : 'Internal note added',
          metadata: { noteId: created.id, visibility },
        },
      });
      return created;
    });
    const [enriched] = await enrichNotesWithAuthors(this.prisma, [note]);
    return enriched;
  }

  async addAdjustment(input: AddOrderAdjustmentInput) {
    if (!input.classDAuthorized) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_CLASS_D_DENIED,
        message: 'Order adjustments require Class D authorization',
      });
    }
    if (!Number.isInteger(input.amountCents)) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TOTALS,
        message: 'amountCents must be an integer',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const adjustment = await tx.orderAdjustment.create({
        data: {
          orderId: order.id,
          kind: input.kind ?? OrderAdjustmentKind.CORRECTION,
          amountCents: input.amountCents,
          reason: input.reason ?? null,
          actorUserId: input.actorUserId ?? null,
          paymentRef: input.paymentRef ?? null,
          metadata: (input.metadata ?? undefined) as
            Prisma.InputJsonValue | undefined,
        },
      });

      const adjustments = await tx.orderAdjustment.findMany({
        where: { orderId: order.id },
      });
      const items = await tx.orderItem.findMany({
        where: { orderId: order.id },
      });
      const recomputed = this.totals.computeOrder({
        lines: items.map((item) => ({
          unitPriceCents: item.unitPriceCents,
          salePriceCents: item.salePriceCents,
          quantity: item.quantity,
          discountCents: item.discountCents,
          taxCents: item.taxCents,
          lineSubtotalCents: item.lineSubtotalCents,
          lineTotalCents: item.lineTotalCents,
        })),
        shippingTotalCents: order.shippingTotalCents,
        discountTotalCents: order.discountTotalCents,
        taxTotalCents: order.taxTotalCents,
        adjustmentAmountsCents: adjustments.map((a) => a.amountCents),
        refundedTotalCents: order.refundedTotalCents,
      });

      await tx.order.update({
        where: { id: order.id },
        data: {
          adjustmentTotalCents: recomputed.adjustmentTotalCents,
          totalCents: recomputed.totalCents,
        },
      });

      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'adjustment_added',
          summary: `Adjustment ${adjustment.kind} ${adjustment.amountCents}¢`,
          metadata: { adjustmentId: adjustment.id },
        },
      });

      return adjustment;
    });
  }

  /**
   * Class D administrative override — may bypass the normal transition graph.
   * Requires non-empty reason. Records history/activity with override source.
   * Platform Audit (GRD-053) is deferred; metadata marks `platformAuditDeferred`.
   */
  async overrideOrder(input: OverrideOrderInput) {
    this.assertClassD(input);
    const reason = input.reason?.trim();
    if (!reason) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_MISSING_FIELD,
        message: 'Override requires a non-empty reason',
      });
    }
    if (!Object.values(OrderStatus).includes(input.toStatus)) {
      throw new BadRequestException({
        code: ErrorCodes.VAL_INVALID_FORMAT,
        message: 'Invalid override toStatus',
      });
    }
    if (input.toStatus === OrderStatus.REFUNDED) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_INVALID_TRANSITION,
        message:
          'REFUNDED status cannot be set via override; it is applied automatically after confirmed full refund',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const fromStatus = order.status;
      if (fromStatus === OrderStatus.FULFILLED) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_INVALID_TRANSITION,
          message: 'Shipped (FULFILLED) orders cannot change status',
        });
      }
      if (fromStatus === input.toStatus) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_INVALID_TRANSITION,
          message: 'Override toStatus must differ from current status',
        });
      }

      const updated = await tx.order.update({
        where: { id: order.id },
        data: { status: input.toStatus },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus,
          toStatus: input.toStatus,
          actorUserId: input.actorUserId ?? null,
          source: 'guardian_override',
          reason,
          metadata: {
            classD: true,
            override: true,
            platformAuditDeferred: true,
            ...(input.metadata ?? {}),
          },
        },
      });

      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'administrative_override',
          summary: `Override ${fromStatus} → ${input.toStatus}`,
          metadata: {
            classD: true,
            fromStatus,
            toStatus: input.toStatus,
            reason,
            platformAuditDeferred: true,
          },
        },
      });

      await this.inventory.applyOverrideInventory(
        fromStatus,
        input.toStatus,
        order.id,
        input.actorUserId ?? undefined,
        tx,
      );

      return updated;
    });
  }

  async softDeleteOrder(input: ClassDOrderInput) {
    this.assertClassD(input);
    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const updated = await tx.order.update({
        where: { id: order.id },
        data: { deletedAt: new Date() },
      });
      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'order_soft_deleted',
          summary: 'Order soft-deleted (Class D)',
          metadata: {
            reason: input.reason ?? null,
            classD: true,
            platformAuditDeferred: true,
          },
        },
      });
      return updated;
    });
  }

  async archiveOrder(input: ClassDOrderInput) {
    this.assertClassD(input);
    return this.prisma.$transaction(async (tx) => {
      const order = await this.requireActiveOrder(tx, input.orderId);
      const updated = await tx.order.update({
        where: { id: order.id },
        data: { archivedAt: new Date() },
      });
      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'order_archived',
          summary: 'Order archived (Class D)',
          metadata: {
            reason: input.reason ?? null,
            classD: true,
            platformAuditDeferred: true,
          },
        },
      });
      return updated;
    });
  }

  async restoreOrder(input: ClassDOrderInput) {
    this.assertClassD(input);
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: input.orderId } });
      if (!order) {
        throw new NotFoundException({
          code: ErrorCodes.ORD_NOT_FOUND,
          message: 'Order not found',
        });
      }
      if (order.deletedAt == null && order.archivedAt == null) {
        throw new BadRequestException({
          code: ErrorCodes.ORD_EDIT_FORBIDDEN,
          message: 'Order is not archived or soft-deleted',
        });
      }
      const updated = await tx.order.update({
        where: { id: order.id },
        data: { deletedAt: null, archivedAt: null },
      });
      await tx.orderActivity.create({
        data: {
          orderId: order.id,
          actorUserId: input.actorUserId ?? null,
          kind: 'order_restored',
          summary: 'Order restored (Class D)',
          metadata: {
            reason: input.reason ?? null,
            classD: true,
            platformAuditDeferred: true,
          },
        },
      });
      return updated;
    });
  }

  private assertClassD(input: ClassDOrderInput): void {
    if (!input.classDAuthorized) {
      throw new BadRequestException({
        code: ErrorCodes.ORD_CLASS_D_DENIED,
        message: 'Class D authorization required',
      });
    }
  }

  private async requireActiveOrder(tx: Tx | PrismaService, orderId: string) {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.deletedAt != null) {
      throw new NotFoundException({
        code: ErrorCodes.ORD_NOT_FOUND,
        message: 'Order not found',
      });
    }
    return order;
  }

  private async allocateOrderNumber(tx: Tx): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `ORD-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;
      const existing = await tx.order.findUnique({
        where: { orderNumber: candidate },
        select: { id: true },
      });
      if (!existing) {
        return candidate;
      }
    }
    throw new ConflictException({
      code: ErrorCodes.ORD_CONFLICT,
      message: 'Unable to allocate unique order number',
    });
  }
}

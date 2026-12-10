import { z } from 'zod';
import { authenticatedProcedure, adminProcedure, router } from '../trpc';
import { LaborCostPostingService, TimeEntryService } from '@glapi/api-service';
import { TRPCError } from '@trpc/server';
import { createReadOnlyAIMeta, createWriteAIMeta, createDeleteAIMeta } from '../ai-meta';
import {
  // Time entry types
  TimeEntryStatusEnum,
  createTimeEntrySchema,
  updateTimeEntrySchema,
  timeEntryFiltersSchema,
  timeEntryListInputSchema,
  submitTimeEntriesSchema,
  approveTimeEntriesSchema,
  rejectTimeEntriesSchema,
  // Labor cost rate types
  createLaborCostRateSchema,
  laborRateFiltersSchema,
  // Employee assignment types
  createEmployeeAssignmentSchema,
  // Common types
  byIdInputSchema,
  uuidArraySchema,
  dateStringSchema,
  optionalPaginationInputSchema,
} from '@glapi/types';

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const timeEntriesRouter = router({
  // ========== Time Entry CRUD Routes ==========

  /**
   * List time entries with optional filters
   */
  list: authenticatedProcedure
    .meta({ ai: createReadOnlyAIMeta('list_time_entries', 'Search and list time entries', {
      scopes: ['time', 'projects', 'global'],
      permissions: ['read:time-entries'],
    }) })
    .input(timeEntryListInputSchema).query(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.list(
      { page: input?.page, limit: input?.limit },
      input?.filters || {},
      input?.orderBy || 'entryDate',
      input?.orderDirection || 'desc'
    );
  }),

  /**
   * Get a single time entry by ID
   */
  getById: authenticatedProcedure
    .meta({ ai: createReadOnlyAIMeta('get_time_entry', 'Get a single time entry by ID', {
      scopes: ['time', 'projects', 'global'],
      permissions: ['read:time-entries'],
    }) })
    .input(byIdInputSchema).query(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    const entry = await service.getById(input.id);

    if (!entry) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Time entry not found',
      });
    }

    return entry;
  }),

  /**
   * Get a time entry with relations (employee, project, approver)
   */
  getByIdWithRelations: authenticatedProcedure.input(byIdInputSchema).query(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    const entry = await service.getByIdWithRelations(input.id);

    if (!entry) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Time entry not found',
      });
    }

    return entry;
  }),

  /**
   * Get entries pending approval for the current user
   */
  getPendingApprovals: authenticatedProcedure.input(optionalPaginationInputSchema.optional()).query(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.getPendingApprovals({ page: input?.page, limit: input?.limit });
  }),

  /**
   * Create a new time entry
   */
  create: authenticatedProcedure
    .meta({ ai: createWriteAIMeta('create_time_entry', 'Create a new time entry', {
      scopes: ['time', 'projects'],
      permissions: ['write:time-entries'],
      riskLevel: 'LOW',
    }) })
    .input(createTimeEntrySchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.create(input);
  }),

  /**
   * Update an existing time entry (DRAFT only)
   */
  update: authenticatedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        data: updateTimeEntrySchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.update(input.id, input.data);
    }),

  /**
   * Delete a time entry (DRAFT only)
   */
  delete: authenticatedProcedure
    .meta({ ai: createDeleteAIMeta('delete_time_entry', 'Delete a draft time entry', {
      scopes: ['time'],
      permissions: ['delete:time-entries'],
      riskLevel: 'LOW',
    }) })
    .input(byIdInputSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    await service.delete(input.id);
    return { success: true };
  }),

  // ========== Approval Workflow Routes ==========

  /**
   * Submit time entries for approval
   */
  submit: authenticatedProcedure.input(submitTimeEntriesSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.submit(input);
  }),

  /**
   * Approve submitted time entries
   */
  approve: authenticatedProcedure
    .meta({ ai: createWriteAIMeta('approve_time_entries', 'Approve submitted time entries', {
      scopes: ['time', 'approvals'],
      permissions: ['approve:time-entries'],
      riskLevel: 'MEDIUM',
      minimumRole: 'manager',
    }) })
    .input(approveTimeEntriesSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.approve(input);
  }),

  /**
   * Reject submitted time entries
   */
  reject: authenticatedProcedure.input(rejectTimeEntriesSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.reject(input);
  }),

  /**
   * Return approved time entries to draft (before posting)
   */
  returnToDraft: authenticatedProcedure
    .input(z.object({ timeEntryIds: uuidArraySchema }))
    .mutation(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.returnToDraft(input.timeEntryIds);
    }),

  /**
   * Post approved time entries to GL
   */
  postToGL: adminProcedure.input(z.object({ timeEntryIds: uuidArraySchema })).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.postToGL(input.timeEntryIds);
  }),

  /**
   * Post the cost of approved time for a subsidiary and date range to the
   * general ledger as one balanced entry (cost of sales or expense against
   * accrued labor), and mark the entries posted.
   */
  postLaborCost: adminProcedure
    .input(
      z.object({
        subsidiaryId: z.string().uuid(),
        periodStart: isoDateSchema,
        periodEnd: isoDateSchema,
        postingDate: isoDateSchema.optional(),
        granularity: z.enum(['summary', 'detail']).default('summary'),
        timeEntryIds: z.array(z.string().uuid()).max(50000).optional(),
        description: z.string().trim().min(1).max(255).optional(),
        idempotencyKey: z.string().trim().min(1).max(255),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const service = new LaborCostPostingService(ctx.serviceContext, { db: ctx.db });
      return service.postLaborCost(
        {
          subsidiaryId: input.subsidiaryId!,
          periodStart: input.periodStart!,
          periodEnd: input.periodEnd!,
          postingDate: input.postingDate,
          granularity: input.granularity,
          timeEntryIds: input.timeEntryIds,
          description: input.description,
        },
        input.idempotencyKey!,
      );
    }),

  /**
   * Reverse a labor-cost posting batch: posts a reversing entry and returns
   * the time entries to APPROVED.
   */
  reverseLaborCost: adminProcedure
    .input(
      z.object({
        batchId: z.string().uuid(),
        reversalDate: isoDateSchema,
        reason: z.string().trim().min(1).max(2000),
        idempotencyKey: z.string().trim().min(1).max(255),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const service = new LaborCostPostingService(ctx.serviceContext, { db: ctx.db });
      return service.reverseLaborCost(
        {
          batchId: input.batchId!,
          reversalDate: input.reversalDate!,
          reason: input.reason!,
        },
        input.idempotencyKey!,
      );
    }),

  // ========== Labor Cost Rate Routes ==========

  /**
   * Create a new labor cost rate
   */
  createLaborRate: adminProcedure.input(createLaborCostRateSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.createLaborRate(input);
  }),

  /**
   * List labor cost rates
   */
  listLaborRates: authenticatedProcedure.input(laborRateFiltersSchema).query(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.listLaborRates(input || {});
  }),

  // ========== Employee Assignment Routes ==========

  /**
   * Create an employee project assignment
   */
  createAssignment: authenticatedProcedure.input(createEmployeeAssignmentSchema).mutation(async ({ ctx, input }) => {
    const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
    return service.createAssignment(input);
  }),

  /**
   * Get my project assignments
   */
  getMyAssignments: authenticatedProcedure
    .input(z.object({ activeOnly: z.boolean().default(true) }).optional())
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.getMyAssignments(input?.activeOnly ?? true);
    }),

  // ========== Reporting Routes ==========

  /**
   * Get summary by employee
   */
  getSummaryByEmployee: authenticatedProcedure
    .input(
      z.object({
        startDate: dateStringSchema,
        endDate: dateStringSchema,
        status: TimeEntryStatusEnum.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.getSummaryByEmployee(input.startDate, input.endDate, input.status);
    }),

  /**
   * Get summary by project
   */
  getSummaryByProject: authenticatedProcedure
    .input(
      z.object({
        startDate: dateStringSchema,
        endDate: dateStringSchema,
        status: TimeEntryStatusEnum.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.getSummaryByProject(input.startDate, input.endDate, input.status);
    }),

  /**
   * Get total hours for an employee
   */
  getEmployeeTotalHours: authenticatedProcedure
    .input(
      z.object({
        employeeId: z.string().uuid(),
        startDate: dateStringSchema,
        endDate: dateStringSchema,
        status: TimeEntryStatusEnum.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.getEmployeeTotalHours(input.employeeId, input.startDate, input.endDate, input.status);
    }),

  /**
   * Get total cost for a project
   */
  getProjectTotalCost: authenticatedProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        status: TimeEntryStatusEnum.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.getProjectTotalCost(input.projectId, input.status);
    }),

  // ========== Posting Batch Routes ==========

  /**
   * List posting batches
   */
  listPostingBatches: authenticatedProcedure
    .input(
      z
        .object({
          page: z.number().int().positive().optional(),
          limit: z.number().int().positive().max(100).optional(),
          status: TimeEntryStatusEnum.optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      return service.listPostingBatches({ page: input?.page, limit: input?.limit }, { status: input?.status });
    }),

  /**
   * Get posting batch by ID
   */
  getPostingBatch: authenticatedProcedure
    .input(z.object({ batchId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const service = new TimeEntryService(ctx.serviceContext, { db: ctx.db });
      const batch = await service.getPostingBatch(input.batchId);
      if (!batch) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Posting batch not found',
        });
      }
      return batch;
    }),
});

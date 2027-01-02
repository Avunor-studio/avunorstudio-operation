import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { OutreachAuditSummary, OutreachSkillStep } from '../../shared/types.js';

// ---------------------------------------------------------------------------
// 1. Identity & Discord-style RBAC
// ---------------------------------------------------------------------------

export const teamMembers = pgTable(
  'team_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clerkUserId: text('clerk_user_id').unique(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    avatarUrl: text('avatar_url'),
    title: text('title'),
    status: text('status').notNull().default('invited'), // active | invited | suspended
    isOwner: boolean('is_owner').notNull().default(false),
    allowOverrides: jsonb('allow_overrides').$type<string[]>().notNull().default([]),
    denyOverrides: jsonb('deny_overrides').$type<string[]>().notNull().default([]),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('team_members_status_idx').on(table.status),
  ],
);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull().unique(),
    description: text('description'),
    color: text('color').notNull().default('#52525b'),
    position: integer('position').notNull().default(0),
    isSystem: boolean('is_system').notNull().default(false),
    allowPermissions: jsonb('allow_permissions').$type<string[]>().notNull().default([]),
    denyPermissions: jsonb('deny_permissions').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('roles_position_idx').on(table.position),
  ],
);

export const memberRoles = pgTable(
  'member_roles',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    assignedBy: uuid('assigned_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.memberId, table.roleId] }),
    index('member_roles_role_id_idx').on(table.roleId),
  ],
);

// ---------------------------------------------------------------------------
// 2. Studio Settings & Integrations
// ---------------------------------------------------------------------------

export const studioSettings = pgTable('studio_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  studioName: text('studio_name').notNull().default('Avunor Studio'),
  legalName: text('legal_name'),
  email: text('email'),
  phone: text('phone'),
  website: text('website'),
  address: text('address'),
  gstin: text('gstin'),
  pan: text('pan'),
  stateCode: text('state_code'),
  defaultCurrency: text('default_currency').notNull().default('INR'),
  defaultTaxRateBps: integer('default_tax_rate_bps').notNull().default(1800),
  invoicePrefix: text('invoice_prefix').notNull().default('INV'),
  quotePrefix: text('quote_prefix').notNull().default('QT'),
  contractPrefix: text('contract_prefix').notNull().default('CTR'),
  defaultPaymentTerms: text('default_payment_terms'),
  defaultNotes: text('default_notes'),
  bankAccountName: text('bank_account_name'),
  bankName: text('bank_name'),
  bankAccountNumber: text('bank_account_number'),
  bankIfsc: text('bank_ifsc'),
  upiId: text('upi_id'),
  logoR2Key: text('logo_r2_key'),
  renewalAlertDays: jsonb('renewal_alert_days').$type<number[]>().notNull().default([30, 14, 7, 1]),
  invoiceReminderDays: jsonb('invoice_reminder_days').$type<number[]>().notNull().default([7, 0, -3, -7]),
  whatsappAlertsEnabled: boolean('whatsapp_alerts_enabled').notNull().default(false),
  emailAlertsEnabled: boolean('email_alerts_enabled').notNull().default(true),
  whatsappRecipient: text('whatsapp_recipient'),
  alertEmailRecipient: text('alert_email_recipient'),
  aiProvider: text('ai_provider').notNull().default('openai'),
  aiModel: text('ai_model'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const oauthConnections = pgTable(
  'oauth_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    provider: text('provider').notNull(), // google_drive | google_calendar | etc.
    memberId: uuid('member_id').references(() => teamMembers.id, { onDelete: 'set null' }),
    accountEmail: text('account_email'),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('oauth_connections_provider_idx').on(table.provider),
  ],
);

// ---------------------------------------------------------------------------
// 3. Clients, Projects, Milestones & Renewals
// ---------------------------------------------------------------------------

export const clients = pgTable(
  'clients',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    companyName: text('company_name'),
    email: text('email'),
    phone: text('phone'),
    whatsapp: text('whatsapp'),
    billingAddress: text('billing_address'),
    gstin: text('gstin'),
    pan: text('pan'),
    stateCode: text('state_code'),
    currency: text('currency').notNull().default('INR'),
    notes: text('notes'),
    isArchived: boolean('is_archived').notNull().default(false),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('clients_archived_name_idx').on(table.isArchived, table.name),
  ],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').unique(),
    description: text('description'),
    status: text('status').notNull().default('planned'), // planned | active | on_hold | completed | archived
    billingType: text('billing_type').notNull().default('fixed'), // fixed | milestone | retainer | hourly
    budgetPaise: bigint('budget_paise', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('INR'),
    startDate: date('start_date'),
    dueDate: date('due_date'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    driveFolderId: text('drive_folder_id'),
    driveFolderUrl: text('drive_folder_url'),
    revisionsIncluded: integer('revisions_included').notNull().default(3),
    revisionsUsed: integer('revisions_used').notNull().default(0),
    figmaUrl: text('figma_url'),
    repoUrl: text('repo_url'),
    stagingUrl: text('staging_url'),
    liveUrl: text('live_url'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('projects_client_id_idx').on(table.clientId),
    index('projects_status_idx').on(table.status),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    projectRole: text('project_role').notNull().default('contributor'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.memberId] }),
    index('project_members_member_id_idx').on(table.memberId),
  ],
);

export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull().default('pending'), // pending | in_progress | completed | blocked
    amountPaise: bigint('amount_paise', { mode: 'number' }),
    dueDate: date('due_date'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('project_milestones_project_sort_idx').on(table.projectId, table.sortOrder),
  ],
);

export const projectTasks = pgTable(
  'project_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    columnStatus: text('column_status').notNull().default('todo'), // todo | in_progress | client_review | done
    priority: text('priority').notNull().default('medium'), // low | medium | high | urgent
    assigneeId: uuid('assignee_id').references(() => teamMembers.id, { onDelete: 'set null' }),
    dueDate: date('due_date'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('project_tasks_project_column_sort_idx').on(
      table.projectId,
      table.columnStatus,
      table.sortOrder,
    ),
    index('project_tasks_assignee_id_idx').on(table.assigneeId),
  ],
);

export const renewalsAssets = pgTable(
  'renewals_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    category: text('category').notNull().default('domain'), // domain | hosting | ssl | saas | email | license | other
    provider: text('provider'),
    identifier: text('identifier'),
    costPaise: bigint('cost_paise', { mode: 'number' }).notNull().default(0),
    chargePaise: bigint('charge_paise', { mode: 'number' }),
    currency: text('currency').notNull().default('INR'),
    billingCycleMonths: integer('billing_cycle_months').notNull().default(12),
    renewsAt: date('renews_at').notNull(),
    autoRenew: boolean('auto_renew').notNull().default(false),
    ownerResponsible: text('owner_responsible').notNull().default('studio'), // studio | client
    status: text('status').notNull().default('active'), // active | expiring_soon | expired | cancelled
    notes: text('notes'),
    lastAlertedAt: timestamp('last_alerted_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('renewals_assets_renews_at_idx').on(table.renewsAt),
    index('renewals_assets_client_id_idx').on(table.clientId),
    index('renewals_assets_project_id_idx').on(table.projectId),
  ],
);

// ---------------------------------------------------------------------------
// 4. Financial Documents, Payments, Expenses, Contracts & Sequences
// ---------------------------------------------------------------------------

export const documentSequences = pgTable(
  'document_sequences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    docType: text('doc_type').notNull(), // quote | invoice | contract
    fiscalYear: text('fiscal_year').notNull(), // e.g. 2026-27
    prefix: text('prefix').notNull(),
    lastNumber: integer('last_number').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('document_sequences_type_fy_idx').on(table.docType, table.fiscalYear),
  ],
);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: text('type').notNull(), // quote | invoice
    docNumber: text('doc_number').notNull().unique(),
    status: text('status').notNull().default('draft'),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    convertedFromQuoteId: uuid('converted_from_quote_id'),
    title: text('title'),
    currency: text('currency').notNull().default('INR'),
    issueDate: date('issue_date').notNull(),
    dueDate: date('due_date'),
    validUntil: date('valid_until'),
    isInterstate: boolean('is_interstate').notNull().default(false),
    subtotalPaise: bigint('subtotal_paise', { mode: 'number' }).notNull().default(0),
    discountPaise: bigint('discount_paise', { mode: 'number' }).notNull().default(0),
    cgstPaise: bigint('cgst_paise', { mode: 'number' }).notNull().default(0),
    sgstPaise: bigint('sgst_paise', { mode: 'number' }).notNull().default(0),
    igstPaise: bigint('igst_paise', { mode: 'number' }).notNull().default(0),
    taxTotalPaise: bigint('tax_total_paise', { mode: 'number' }).notNull().default(0),
    totalPaise: bigint('total_paise', { mode: 'number' }).notNull().default(0),
    amountPaidPaise: bigint('amount_paid_paise', { mode: 'number' }).notNull().default(0),
    notes: text('notes'),
    terms: text('terms'),
    shareToken: text('share_token').notNull().unique(),
    pdfR2Key: text('pdf_r2_key'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('documents_status_due_date_idx').on(table.status, table.dueDate),
    index('documents_client_id_idx').on(table.clientId),
    index('documents_project_id_idx').on(table.projectId),
  ],
);

export const documentItems = pgTable(
  'document_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    hsnSac: text('hsn_sac'),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull().default('1'),
    unit: text('unit').notNull().default('unit'),
    unitPricePaise: bigint('unit_price_paise', { mode: 'number' }).notNull().default(0),
    taxRateBps: integer('tax_rate_bps').notNull().default(1800),
    lineSubtotalPaise: bigint('line_subtotal_paise', { mode: 'number' }).notNull().default(0),
    lineTaxPaise: bigint('line_tax_paise', { mode: 'number' }).notNull().default(0),
    lineTotalPaise: bigint('line_total_paise', { mode: 'number' }).notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    index('document_items_document_sort_idx').on(table.documentId, table.sortOrder),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    method: text('method').notNull().default('bank_transfer'),
    reference: text('reference'),
    paidAt: date('paid_at').notNull(),
    notes: text('notes'),
    recordedBy: uuid('recorded_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('payments_document_id_idx').on(table.documentId),
    index('payments_paid_at_idx').on(table.paidAt),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    category: text('category').notNull(),
    vendor: text('vendor'),
    description: text('description').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    taxPaise: bigint('tax_paise', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('INR'),
    expenseDate: date('expense_date').notNull(),
    isReimbursable: boolean('is_reimbursable').notNull().default(false),
    receiptR2Key: text('receipt_r2_key'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('expenses_expense_date_idx').on(table.expenseDate),
    index('expenses_project_id_idx').on(table.projectId),
  ],
);

export const contracts = pgTable(
  'contracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    contractNumber: text('contract_number').notNull().unique(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    bodyMarkdown: text('body_markdown').notNull(),
    status: text('status').notNull().default('draft'), // draft | sent | viewed | signed | expired | void
    valuePaise: bigint('value_paise', { mode: 'number' }),
    currency: text('currency').notNull().default('INR'),
    effectiveDate: date('effective_date'),
    expiresAt: date('expires_at'),
    shareToken: text('share_token').notNull().unique(),
    signedByName: text('signed_by_name'),
    signedByEmail: text('signed_by_email'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signatureIp: text('signature_ip'),
    pdfR2Key: text('pdf_r2_key'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('contracts_client_id_idx').on(table.clientId),
    index('contracts_status_idx').on(table.status),
  ],
);

// ---------------------------------------------------------------------------
// 5. AI Ops Agent Threads, Messages & Human-in-the-Loop Approvals
// ---------------------------------------------------------------------------

export const agentThreads = pgTable(
  'agent_threads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New conversation'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_threads_member_updated_idx').on(table.memberId, table.updatedAt),
  ],
);

export const agentMessages = pgTable(
  'agent_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => agentThreads.id, { onDelete: 'cascade' }),
    role: text('role').notNull(), // user | assistant | system | tool
    content: text('content').notNull(),
    toolCallsJson: jsonb('tool_calls_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_messages_thread_created_idx').on(table.threadId, table.createdAt),
  ],
);

export const agentToolApprovals = pgTable(
  'agent_tool_approvals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => agentThreads.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => agentMessages.id, { onDelete: 'set null' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    summary: text('summary').notNull(),
    argsJson: jsonb('args_json').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'), // pending | approved | rejected | executed | failed
    reviewedBy: uuid('reviewed_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    resultJson: jsonb('result_json'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_tool_approvals_status_created_idx').on(table.status, table.createdAt),
    index('agent_tool_approvals_thread_id_idx').on(table.threadId),
  ],
);

// ---------------------------------------------------------------------------
// 6. Alerts & Audit Logs
// ---------------------------------------------------------------------------

export const alertLogs = pgTable(
  'alert_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    alertKey: text('alert_key').notNull().unique(), // idempotency key e.g. renewal:<id>:7d
    channel: text('channel').notNull(), // email | whatsapp
    entityType: text('entity_type').notNull(), // renewal | invoice
    entityId: uuid('entity_id').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject'),
    status: text('status').notNull().default('sent'), // sent | failed | skipped
    errorMessage: text('error_message'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('alert_logs_entity_idx').on(table.entityType, table.entityId),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorMemberId: uuid('actor_member_id').references(() => teamMembers.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    summary: text('summary').notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_entity_idx').on(table.entityType, table.entityId),
    index('audit_logs_created_at_idx').on(table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// 7. Buffer-Style Social Channels & Video Publishing (YouTube & Instagram)
// ---------------------------------------------------------------------------

export const socialChannels = pgTable(
  'social_channels',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    platform: text('platform').notNull(), // youtube | instagram
    externalAccountId: text('external_account_id').notNull(), // YouTube channelId | IG igUserId
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    displayName: text('display_name').notNull(),
    handle: text('handle'),
    avatarUrl: text('avatar_url'),
    followersCount: bigint('followers_count', { mode: 'number' }).notNull().default(0),
    totalViewsCount: bigint('total_views_count', { mode: 'number' }).notNull().default(0),
    mediaCount: integer('media_count').notNull().default(0),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    status: text('status').notNull().default('connected'), // connected | expired | disconnected
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    connectedBy: uuid('connected_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('social_channels_platform_account_idx').on(table.platform, table.externalAccountId),
    index('social_channels_client_id_idx').on(table.clientId),
  ],
);

export const socialPosts = pgTable(
  'social_posts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    channelId: uuid('channel_id').references(() => socialChannels.id, { onDelete: 'set null' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    platform: text('platform').notNull(), // youtube | instagram
    mediaType: text('media_type').notNull().default('video'), // video | short | reel | post
    title: text('title').notNull(),
    caption: text('caption'),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    privacyStatus: text('privacy_status').notNull().default('public'), // public | unlisted | private
    shareToFeed: boolean('share_to_feed').notNull().default(true),
    mediaUrl: text('media_url'),
    status: text('status').notNull().default('draft'), // draft | scheduled | publishing | uploading | published | failed
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    externalId: text('external_id'),
    externalUrl: text('external_url'),
    videoR2Key: text('video_r2_key'),
    thumbnailUrl: text('thumbnail_url'),
    viewsCount: bigint('views_count', { mode: 'number' }).notNull().default(0),
    reachCount: bigint('reach_count', { mode: 'number' }).notNull().default(0),
    likesCount: bigint('likes_count', { mode: 'number' }).notNull().default(0),
    commentsCount: bigint('comments_count', { mode: 'number' }).notNull().default(0),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('social_posts_platform_created_idx').on(table.platform, table.createdAt),
    index('social_posts_channel_status_idx').on(table.channelId, table.status),
    index('social_posts_status_scheduled_idx').on(table.status, table.scheduledFor),
    index('social_posts_external_id_idx').on(table.externalId),
  ],
);

// ---------------------------------------------------------------------------
// 8. Automated Outreach & Skills Engine
// ---------------------------------------------------------------------------

export const outreachSkills = pgTable(
  'outreach_skills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    segment: text('segment').notNull().default('local_business'), // local_business | global_saas | global_founder | custom
    channel: text('channel').notNull().default('multi'), // email | instagram_dm | linkedin_dm | whatsapp_script | multi
    description: text('description'),
    systemPrompt: text('system_prompt').notNull().default(''),
    sequenceStepsJson: jsonb('sequence_steps_json').$type<OutreachSkillStep[]>().notNull().default([]),
    portfolioLinksJson: jsonb('portfolio_links_json').$type<string[]>().notNull().default([]),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_skills_segment_active_idx').on(table.segment, table.isActive),
  ],
);

export const outreachCampaigns = pgTable(
  'outreach_campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    skillId: uuid('skill_id').references(() => outreachSkills.id, { onDelete: 'set null' }),
    segment: text('segment').notNull().default('local_business'), // local_business | global_saas | global_founder | custom
    status: text('status').notNull().default('draft'), // draft | active | paused | completed
    sendMode: text('send_mode').notNull().default('approval_required'), // approval_required | auto_send
    fromName: text('from_name'),
    fromEmail: text('from_email'),
    replyToEmail: text('reply_to_email'),
    dailyLimit: integer('daily_limit').notNull().default(25),
    sendWindowStartHour: integer('send_window_start_hour').notNull().default(9),
    sendWindowEndHour: integer('send_window_end_hour').notNull().default(19),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_campaigns_status_idx').on(table.status),
    index('outreach_campaigns_skill_id_idx').on(table.skillId),
  ],
);

export const outreachLeads = pgTable(
  'outreach_leads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    campaignId: uuid('campaign_id').references(() => outreachCampaigns.id, { onDelete: 'set null' }),
    companyName: text('company_name').notNull(),
    contactName: text('contact_name'),
    contactTitle: text('contact_title'),
    email: text('email'),
    phone: text('phone'),
    websiteUrl: text('website_url'),
    instagramHandle: text('instagram_handle'),
    linkedinUrl: text('linkedin_url'),
    city: text('city'),
    country: text('country'),
    segment: text('segment').notNull().default('local_business'),
    source: text('source').notNull().default('manual'),
    stage: text('stage').notNull().default('new'),
    auditSummaryJson: jsonb('audit_summary_json').$type<OutreachAuditSummary | null>(),
    aiScore: integer('ai_score').notNull().default(0),
    notes: text('notes'),
    lastReplyText: text('last_reply_text'),
    lastReplyIntent: text('last_reply_intent'),
    convertedClientId: uuid('converted_client_id').references(() => clients.id, { onDelete: 'set null' }),
    externalSellbirdId: text('external_sellbird_id'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_leads_campaign_id_idx').on(table.campaignId),
    index('outreach_leads_stage_idx').on(table.stage),
    index('outreach_leads_segment_idx').on(table.segment),
    index('outreach_leads_email_idx').on(table.email),
    index('outreach_leads_website_url_idx').on(table.websiteUrl),
  ],
);

export const outreachMessages = pgTable(
  'outreach_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => outreachLeads.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id').references(() => outreachCampaigns.id, { onDelete: 'set null' }),
    skillId: uuid('skill_id').references(() => outreachSkills.id, { onDelete: 'set null' }),
    stepNumber: integer('step_number').notNull().default(1),
    channel: text('channel').notNull().default('email'),
    subject: text('subject'),
    bodyText: text('body_text').notNull(),
    bodyHtml: text('body_html'),
    status: text('status').notNull().default('draft'),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    provider: text('provider').default('resend'),
    providerMessageId: text('provider_message_id'),
    unsubscribeToken: text('unsubscribe_token'),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    approvedBy: uuid('approved_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_messages_lead_step_idx').on(table.leadId, table.stepNumber),
    index('outreach_messages_status_scheduled_idx').on(table.status, table.scheduledFor),
    index('outreach_messages_campaign_status_idx').on(table.campaignId, table.status),
    uniqueIndex('outreach_messages_unsubscribe_token_idx').on(table.unsubscribeToken),
  ],
);

export const outreachSuppressions = pgTable(
  'outreach_suppressions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').unique(),
    domain: text('domain'),
    reason: text('reason').notNull().default('unsubscribed'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_suppressions_domain_idx').on(table.domain),
  ],
);

export const outreachDiscoveryRuns = pgTable(
  'outreach_discovery_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    query: text('query').notNull(),
    location: text('location'),
    segment: text('segment').notNull().default('local_business'),
    source: text('source').notNull(),
    resultsFound: integer('results_found').notNull().default(0),
    leadsImported: integer('leads_imported').notNull().default(0),
    createdBy: uuid('created_by').references(() => teamMembers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('outreach_discovery_runs_created_at_idx').on(table.createdAt),
  ],
);

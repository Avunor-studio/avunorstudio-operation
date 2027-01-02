import type { PermissionKey } from './permissions.js';

export type MemberStatus = 'active' | 'invited' | 'suspended';
export type ProjectStatus = 'planned' | 'active' | 'on_hold' | 'completed' | 'archived';
export type MilestoneStatus = 'pending' | 'in_progress' | 'completed' | 'blocked';
export type BillingType = 'fixed' | 'milestone' | 'retainer' | 'hourly';
export type RenewalCategory = 'domain' | 'hosting' | 'ssl' | 'saas' | 'email' | 'license' | 'other';
export type RenewalStatus = 'active' | 'expiring_soon' | 'expired' | 'cancelled';
export type DocumentType = 'quote' | 'invoice';
export type DocumentStatus = 'draft' | 'sent' | 'viewed' | 'accepted' | 'partially_paid' | 'paid' | 'overdue' | 'void' | 'rejected';
export type PaymentMethod = 'bank_transfer' | 'upi' | 'card' | 'cash' | 'cheque' | 'other';
export type ContractStatus = 'draft' | 'sent' | 'viewed' | 'signed' | 'expired' | 'void';
export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
export type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'GBP';
export type AiProvider = 'openai' | 'google';
export type TaskColumnStatus = 'todo' | 'in_progress' | 'client_review' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';
export type SocialPlatform = 'youtube' | 'instagram';
export type SocialMediaType = 'video' | 'short' | 'reel' | 'post';
export type SocialPostStatus = 'draft' | 'scheduled' | 'publishing' | 'uploading' | 'published' | 'failed';
export type SocialChannelStatus = 'connected' | 'expired' | 'disconnected';
export type YouTubePrivacyStatus = 'public' | 'unlisted' | 'private';

export interface RoleDTO {
  id: string;
  name: string;
  description: string | null;
  color: string;
  position: number;
  isSystem: boolean;
  allowPermissions: PermissionKey[];
  denyPermissions: PermissionKey[];
  memberCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMemberDTO {
  id: string;
  clerkUserId: string | null;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  title: string | null;
  status: MemberStatus;
  isOwner: boolean;
  roles: Pick<RoleDTO, 'id' | 'name' | 'color' | 'position'>[];
  allowOverrides: PermissionKey[];
  denyOverrides: PermissionKey[];
  highestRolePosition: number;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MeResponse {
  member: TeamMemberDTO;
  permissions: PermissionKey[];
  roles: RoleDTO[];
  highestRolePosition: number;
  studioName: string;
  devBypass: boolean;
}

export interface ClientDTO {
  id: string;
  name: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  billingAddress: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  currency: CurrencyCode;
  notes: string | null;
  isArchived: boolean;
  projectCount?: number;
  totalBilledPaise?: number;
  outstandingPaise?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MilestoneDTO {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: MilestoneStatus;
  amountPaise: number | null;
  dueDate: string | null;
  completedAt: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDTO {
  id: string;
  clientId: string;
  clientName?: string;
  name: string;
  code: string | null;
  description: string | null;
  status: ProjectStatus;
  billingType: BillingType;
  budgetPaise: number;
  currency: CurrencyCode;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  driveFolderId: string | null;
  driveFolderUrl: string | null;
  revisionsIncluded: number;
  revisionsUsed: number;
  figmaUrl: string | null;
  repoUrl: string | null;
  stagingUrl: string | null;
  liveUrl: string | null;
  members?: Pick<TeamMemberDTO, 'id' | 'fullName' | 'email' | 'avatarUrl' | 'title'>[];
  milestones?: MilestoneDTO[];
  invoicedPaise?: number;
  collectedPaise?: number;
  expensePaise?: number;
  profitPaise?: number;
  createdAt: string;
  updatedAt: string;
}

export interface RenewalDTO {
  id: string;
  clientId: string | null;
  clientName?: string | null;
  projectId: string | null;
  projectName?: string | null;
  name: string;
  category: RenewalCategory;
  provider: string | null;
  identifier: string | null;
  costPaise: number;
  chargePaise: number | null;
  currency: CurrencyCode;
  billingCycleMonths: number;
  renewsAt: string;
  autoRenew: boolean;
  ownerResponsible: 'studio' | 'client';
  status: RenewalStatus;
  notes: string | null;
  lastAlertedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentItemDTO {
  id: string;
  documentId: string;
  description: string;
  hsnSac: string | null;
  quantity: number;
  unit: string;
  unitPricePaise: number;
  taxRateBps: number;
  lineSubtotalPaise: number;
  lineTaxPaise: number;
  lineTotalPaise: number;
  sortOrder: number;
}

export interface PaymentDTO {
  id: string;
  documentId: string;
  documentNumber?: string;
  amountPaise: number;
  method: PaymentMethod;
  reference: string | null;
  paidAt: string;
  notes: string | null;
  recordedBy: string | null;
  recordedByName?: string | null;
  createdAt: string;
}

export interface DocumentDTO {
  id: string;
  type: DocumentType;
  docNumber: string;
  status: DocumentStatus;
  clientId: string;
  clientName?: string;
  projectId: string | null;
  projectName?: string | null;
  convertedFromQuoteId: string | null;
  title: string | null;
  currency: CurrencyCode;
  issueDate: string;
  dueDate: string | null;
  validUntil: string | null;
  isInterstate: boolean;
  subtotalPaise: number;
  discountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxTotalPaise: number;
  totalPaise: number;
  amountPaidPaise: number;
  balanceDuePaise: number;
  notes: string | null;
  terms: string | null;
  shareToken: string;
  pdfR2Key: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  paidAt: string | null;
  items?: DocumentItemDTO[];
  payments?: PaymentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseDTO {
  id: string;
  projectId: string | null;
  projectName?: string | null;
  clientId: string | null;
  clientName?: string | null;
  category: string;
  vendor: string | null;
  description: string;
  amountPaise: number;
  taxPaise: number;
  currency: CurrencyCode;
  expenseDate: string;
  isReimbursable: boolean;
  receiptR2Key: string | null;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContractDTO {
  id: string;
  contractNumber: string;
  clientId: string;
  clientName?: string;
  projectId: string | null;
  projectName?: string | null;
  title: string;
  bodyMarkdown: string;
  status: ContractStatus;
  valuePaise: number | null;
  currency: CurrencyCode;
  effectiveDate: string | null;
  expiresAt: string | null;
  shareToken: string;
  signedByName: string | null;
  signedByEmail: string | null;
  signedAt: string | null;
  signatureIp: string | null;
  pdfR2Key: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudioSettingsDTO {
  id: string;
  studioName: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  defaultCurrency: CurrencyCode;
  defaultTaxRateBps: number;
  invoicePrefix: string;
  quotePrefix: string;
  contractPrefix: string;
  defaultPaymentTerms: string | null;
  defaultNotes: string | null;
  bankAccountName: string | null;
  bankName: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  upiId: string | null;
  logoR2Key: string | null;
  renewalAlertDays: number[];
  invoiceReminderDays: number[];
  whatsappAlertsEnabled: boolean;
  emailAlertsEnabled: boolean;
  whatsappRecipient: string | null;
  alertEmailRecipient: string | null;
  aiProvider: AiProvider;
  aiModel: string | null;
  updatedAt: string;
}

export interface DashboardDTO {
  currency: CurrencyCode;
  revenueCollectedPaise: number;
  outstandingReceivablesPaise: number;
  overduePaise: number;
  overdueCount: number;
  totalExpensesPaise: number;
  netProfitPaise: number | null;
  activeProjectsCount: number;
  activeClientsCount: number;
  upcomingRenewals: RenewalDTO[];
  overdueInvoices: DocumentDTO[];
  recentPayments: PaymentDTO[];
  monthlyCashflow: {
    month: string;
    collectedPaise: number;
    expensesPaise: number;
  }[];
}

export interface AgentThreadDTO {
  id: string;
  memberId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentMessageDTO {
  id: string;
  threadId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  toolCallsJson: unknown | null;
  createdAt: string;
}

export interface AgentApprovalDTO {
  id: string;
  threadId: string;
  messageId: string | null;
  requestedBy: string;
  toolName: string;
  summary: string;
  argsJson: Record<string, unknown>;
  status: AgentApprovalStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  resultJson: unknown | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface PublicInvoiceDTO {
  docNumber: string;
  type: DocumentType;
  status: DocumentStatus;
  title: string | null;
  currency: CurrencyCode;
  issueDate: string;
  dueDate: string | null;
  isInterstate: boolean;
  subtotalPaise: number;
  discountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxTotalPaise: number;
  totalPaise: number;
  amountPaidPaise: number;
  balanceDuePaise: number;
  notes: string | null;
  terms: string | null;
  studio: {
    studioName: string;
    legalName: string | null;
    email: string | null;
    phone: string | null;
    address: string | null;
    gstin: string | null;
    bankAccountName: string | null;
    bankName: string | null;
    bankAccountNumber: string | null;
    bankIfsc: string | null;
    upiId: string | null;
  };
  client: {
    name: string;
    companyName: string | null;
    billingAddress: string | null;
    gstin: string | null;
  };
  items: Pick<
    DocumentItemDTO,
    | 'description'
    | 'hsnSac'
    | 'quantity'
    | 'unit'
    | 'unitPricePaise'
    | 'taxRateBps'
    | 'lineSubtotalPaise'
    | 'lineTaxPaise'
    | 'lineTotalPaise'
  >[];
  payments: Pick<PaymentDTO, 'amountPaise' | 'method' | 'reference' | 'paidAt'>[];
}

export interface PublicContractDTO {
  contractNumber: string;
  title: string;
  bodyMarkdown: string;
  status: ContractStatus;
  valuePaise: number | null;
  currency: CurrencyCode;
  effectiveDate: string | null;
  expiresAt: string | null;
  signedByName: string | null;
  signedAt: string | null;
  studio: {
    studioName: string;
    legalName: string | null;
    email: string | null;
    address: string | null;
    gstin: string | null;
  };
  client: {
    name: string;
    companyName: string | null;
    billingAddress: string | null;
    gstin: string | null;
  };
}

export interface TaskDTO {
  id: string;
  projectId: string;
  projectName?: string;
  clientName?: string;
  title: string;
  description: string | null;
  columnStatus: TaskColumnStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  assigneeName?: string | null;
  assigneeAvatarUrl?: string | null;
  dueDate: string | null;
  sortOrder: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SocialChannelDTO {
  id: string;
  platform: SocialPlatform;
  externalAccountId: string;
  clientId: string | null;
  clientName?: string | null;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  followersCount: number;
  totalViewsCount: number;
  mediaCount: number;
  status: SocialChannelStatus;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PendingSocialChannelDTO {
  platform: SocialPlatform;
  externalAccountId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  followersCount: number;
  totalViewsCount: number;
  mediaCount: number;
  alreadyConnected?: boolean;
}

export interface SocialPostDTO {
  id: string;
  channelId: string | null;
  channelName?: string | null;
  channelHandle?: string | null;
  clientId: string | null;
  projectId: string | null;
  platform: SocialPlatform;
  mediaType: SocialMediaType;
  title: string;
  caption: string | null;
  tags: string[];
  privacyStatus: YouTubePrivacyStatus;
  shareToFeed: boolean;
  mediaUrl: string | null;
  status: SocialPostStatus;
  scheduledFor: string | null;
  externalId: string | null;
  externalUrl: string | null;
  videoR2Key: string | null;
  thumbnailUrl: string | null;
  viewsCount: number;
  reachCount: number;
  likesCount: number;
  commentsCount: number;
  publishedAt: string | null;
  lastSyncedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface YouTubeChannelStatsDTO {
  connected: boolean;
  channelId?: string | null;
  title?: string | null;
  handle?: string | null;
  thumbnailUrl?: string | null;
  subscriberCount: number;
  viewCount: number;
  videoCount: number;
  accountEmail?: string | null;
  configured: boolean;
}

export interface YouTubeVideoDTO {
  id: string;
  title: string;
  description: string;
  publishedAt: string;
  thumbnailUrl: string | null;
  url: string;
  privacyStatus: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  duration?: string | null;
}

export interface InstagramProfileStatsDTO {
  connected: boolean;
  igUserId?: string | null;
  username?: string | null;
  name?: string | null;
  profilePictureUrl?: string | null;
  followersCount: number;
  followsCount: number;
  mediaCount: number;
  configured: boolean;
}

export interface InstagramMediaDTO {
  id: string;
  caption: string | null;
  mediaType: string;
  mediaProductType: string | null;
  permalink: string | null;
  thumbnailUrl: string | null;
  timestamp: string;
  viewCount: number;
  reachCount: number;
  likeCount: number;
  commentCount: number;
}

// ---------------------------------------------------------------------------
// Automated Outreach & Skills Engine
// ---------------------------------------------------------------------------

export type OutreachSegment = 'local_business' | 'global_saas' | 'global_founder' | 'custom';
export type OutreachChannel = 'email' | 'instagram_dm' | 'linkedin_dm' | 'whatsapp_script' | 'multi';
export type OutreachLeadStage =
  | 'new'
  | 'audited'
  | 'drafted'
  | 'queued'
  | 'contacted'
  | 'replied'
  | 'interested'
  | 'converted'
  | 'not_interested'
  | 'suppressed';
export type OutreachMessageStatus =
  | 'draft'
  | 'approved'
  | 'scheduled'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'cancelled'
  | 'skipped';
export type OutreachCampaignStatus = 'draft' | 'active' | 'paused' | 'completed';
export type OutreachSendMode = 'approval_required' | 'auto_send';
export type OutreachReplyIntent = 'interested' | 'pricing' | 'objection' | 'later' | 'unsubscribe';

export interface OutreachSkillStep {
  stepNumber: number;
  dayOffset: number;
  channel: Exclude<OutreachChannel, 'multi'>;
  goal: string;
  instructions: string;
  subjectHint?: string;
}

export interface OutreachSkillDTO {
  id: string;
  slug: string;
  name: string;
  segment: OutreachSegment;
  channel: OutreachChannel;
  description: string | null;
  systemPrompt: string;
  sequenceSteps: OutreachSkillStep[];
  portfolioLinks: string[];
  isSystem: boolean;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachAuditSummary {
  url: string;
  reachable: boolean;
  httpStatus: number | null;
  loadTimeMs: number | null;
  title: string | null;
  hasMetaDescription: boolean;
  hasViewport: boolean;
  hasSsl: boolean;
  hasOgTags: boolean;
  hasClearCta: boolean;
  hasSchemaMarkup: boolean;
  hasBookingOrForm: boolean;
  techHints: string[];
  issues: string[];
  opportunities: string[];
  pitchAngle: string;
  score: number;
  auditedAt: string;
}

export interface OutreachCampaignDTO {
  id: string;
  name: string;
  skillId: string | null;
  skillName?: string | null;
  segment: OutreachSegment;
  status: OutreachCampaignStatus;
  sendMode: OutreachSendMode;
  fromName: string | null;
  fromEmail: string | null;
  replyToEmail: string | null;
  dailyLimit: number;
  sendWindowStartHour: number;
  sendWindowEndHour: number;
  timezone: string;
  leadCount?: number;
  sentCount?: number;
  repliedCount?: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachLeadDTO {
  id: string;
  campaignId: string | null;
  campaignName?: string | null;
  companyName: string;
  contactName: string | null;
  contactTitle: string | null;
  email: string | null;
  phone: string | null;
  websiteUrl: string | null;
  instagramHandle: string | null;
  linkedinUrl: string | null;
  city: string | null;
  country: string | null;
  segment: OutreachSegment;
  source: string;
  stage: OutreachLeadStage;
  auditSummary: OutreachAuditSummary | null;
  aiScore: number;
  notes: string | null;
  lastReplyText: string | null;
  lastReplyIntent: OutreachReplyIntent | string | null;
  convertedClientId: string | null;
  externalSellbirdId: string | null;
  messageCount?: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachMessageDTO {
  id: string;
  leadId: string;
  leadCompanyName?: string | null;
  leadEmail?: string | null;
  campaignId: string | null;
  campaignName?: string | null;
  skillId: string | null;
  stepNumber: number;
  channel: Exclude<OutreachChannel, 'multi'>;
  subject: string | null;
  bodyText: string;
  bodyHtml: string | null;
  status: OutreachMessageStatus;
  scheduledFor: string | null;
  sentAt: string | null;
  provider: string | null;
  providerMessageId: string | null;
  unsubscribeToken: string | null;
  errorMessage: string | null;
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachSuppressionDTO {
  id: string;
  email: string | null;
  domain: string | null;
  reason: string;
  notes: string | null;
  createdAt: string;
}

export interface OutreachDiscoveryRunDTO {
  id: string;
  query: string;
  location: string | null;
  segment: OutreachSegment;
  source: string;
  resultsFound: number;
  leadsImported: number;
  createdBy: string | null;
  createdAt: string;
}

export interface OutreachOverviewDTO {
  totalLeads: number;
  auditedLeads: number;
  queuedMessages: number;
  pendingApprovalMessages: number;
  sentToday: number;
  totalSent: number;
  repliedLeads: number;
  interestedLeads: number;
  convertedClients: number;
  suppressedCount: number;
  activeCampaigns: number;
  activeSkills: number;
  stageCounts: Record<OutreachLeadStage, number>;
}

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Layers,
  Mail,
  MessageCircle,
  MessageSquareText,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react';
import type {
  OutreachAuditSummary,
  OutreachCampaignDTO,
  OutreachCampaignStatus,
  OutreachChannel,
  OutreachDiscoveryRunDTO,
  OutreachLeadDTO,
  OutreachLeadStage,
  OutreachMessageDTO,
  OutreachMessageStatus,
  OutreachOverviewDTO,
  OutreachReplyIntent,
  OutreachSegment,
  OutreachSendMode,
  OutreachSkillDTO,
  OutreachSkillStep,
  OutreachSuppressionDTO,
} from '../../shared/types';
import {
  AccessDenied,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  StatTile,
  Textarea,
  cn,
  type BadgeTone,
} from '../components/Ui';
import { usePermissions } from '../context/AuthContext';
import {
  outreachApi,
  type OutreachConfigDTO,
  type OutreachDiscoverResponse,
  type OutreachDripRunResult,
  type OutreachImportCsvResponse,
  type OutreachReplyAnalysis,
} from '../lib/api';
import { formatDate, formatDateTime, labelize } from '../lib/format';

type OutreachTab = 'leads' | 'discover' | 'campaigns' | 'dms' | 'skills' | 'deliverability';
type EmailQueueFilter = 'all' | 'pending' | 'approved' | 'scheduled' | 'sent' | 'failed';
type DmChannelFilter = 'all' | 'instagram_dm' | 'linkedin_dm' | 'whatsapp_script';

const DEFAULT_OVERVIEW: OutreachOverviewDTO = {
  totalLeads: 0,
  auditedLeads: 0,
  queuedMessages: 0,
  pendingApprovalMessages: 0,
  sentToday: 0,
  totalSent: 0,
  repliedLeads: 0,
  interestedLeads: 0,
  convertedClients: 0,
  suppressedCount: 0,
  activeCampaigns: 0,
  activeSkills: 0,
  stageCounts: {
    new: 0,
    audited: 0,
    drafted: 0,
    queued: 0,
    contacted: 0,
    replied: 0,
    interested: 0,
    converted: 0,
    not_interested: 0,
    suppressed: 0,
  },
};

const DEFAULT_CONFIG: OutreachConfigDTO = {
  resendConfigured: false,
  outreachFromEmail: null,
  fallbackFromEmail: 'ops@avunorstudio.com',
  usingSecondaryDomain: false,
  googlePlacesConfigured: false,
  serperConfigured: false,
  sellbirdConfigured: false,
  mcpUrl: '/api/mcp',
};

const SEGMENT_OPTIONS: ReadonlyArray<{ value: OutreachSegment; label: string }> = [
  { value: 'local_business', label: 'Local Business' },
  { value: 'global_saas', label: 'Global SaaS' },
  { value: 'global_founder', label: 'Global Founders' },
  { value: 'custom', label: 'Custom' },
];

const LEAD_STAGE_PILLS: ReadonlyArray<{ value: OutreachLeadStage | ''; label: string }> = [
  { value: '', label: 'All' },
  { value: 'new', label: 'New' },
  { value: 'audited', label: 'Audited' },
  { value: 'drafted', label: 'Drafted' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'replied', label: 'Replied' },
  { value: 'interested', label: 'Interested' },
  { value: 'converted', label: 'Converted' },
];

const CHANNEL_OPTIONS: ReadonlyArray<{ value: OutreachChannel; label: string }> = [
  { value: 'email', label: 'Email' },
  { value: 'instagram_dm', label: 'Instagram DM' },
  { value: 'linkedin_dm', label: 'LinkedIn DM' },
  { value: 'whatsapp_script', label: 'WhatsApp Script' },
  { value: 'multi', label: 'Multi-Channel' },
];

const STEP_CHANNEL_OPTIONS: ReadonlyArray<{
  value: Exclude<OutreachChannel, 'multi'>;
  label: string;
}> = [
  { value: 'email', label: 'Email' },
  { value: 'instagram_dm', label: 'Instagram DM' },
  { value: 'linkedin_dm', label: 'LinkedIn DM' },
  { value: 'whatsapp_script', label: 'WhatsApp Script' },
];

const SAMPLE_CSV = `company_name,contact_name,contact_title,email,phone,website_url,instagram_handle,linkedin_url,city,country
Apex Dental Studio,Dr. Priya Nair,Founder,priya@apexdental.example,+919876543210,https://apexdental.example,@apexdentalstudio,,Bengaluru,India
MetricPulse AI,Jordan Lee,CEO,jordan@metricpulse.example,,https://metricpulse.example,,https://linkedin.com/in/jordanlee,San Francisco,USA`;

const MCP_OUTREACH_TOOLS = [
  {
    name: 'outreach_list_skills',
    description: 'List active Outreach Skills playbooks and multi-channel follow-up steps.',
  },
  {
    name: 'outreach_import_leads',
    description: 'Bulk import prospect leads into the Outreach pipeline with deduplication & DNC filtering.',
  },
  {
    name: 'outreach_audit_website',
    description: 'Run a live conversion, SEO, mobile, SSL, and tech-hint audit on a prospect website.',
  },
  {
    name: 'outreach_generate_sequence',
    description: 'Generate personalized multi-step email sequences and social DM scripts using a Skill.',
  },
  {
    name: 'outreach_list_pipeline',
    description: 'List outreach pipeline leads with stage counts and pending message totals.',
  },
] as const;

function segmentLabel(segment: OutreachSegment): string {
  return SEGMENT_OPTIONS.find((s) => s.value === segment)?.label ?? labelize(segment);
}

function segmentTone(segment: OutreachSegment): BadgeTone {
  switch (segment) {
    case 'local_business':
      return 'amber';
    case 'global_saas':
      return 'blue';
    case 'global_founder':
      return 'violet';
    default:
      return 'neutral';
  }
}

function stageTone(stage: OutreachLeadStage): BadgeTone {
  switch (stage) {
    case 'converted':
    case 'interested':
      return 'emerald';
    case 'replied':
      return 'blue';
    case 'audited':
    case 'drafted':
    case 'queued':
      return 'violet';
    case 'contacted':
      return 'amber';
    case 'suppressed':
    case 'not_interested':
      return 'crimson';
    default:
      return 'neutral';
  }
}

function messageStatusTone(status: OutreachMessageStatus): BadgeTone {
  switch (status) {
    case 'sent':
    case 'approved':
      return 'emerald';
    case 'scheduled':
    case 'sending':
      return 'blue';
    case 'draft':
      return 'amber';
    case 'failed':
      return 'crimson';
    default:
      return 'neutral';
  }
}

function campaignStatusTone(status: OutreachCampaignStatus): BadgeTone {
  switch (status) {
    case 'active':
      return 'emerald';
    case 'paused':
      return 'amber';
    case 'completed':
      return 'blue';
    default:
      return 'neutral';
  }
}

function intentTone(intent: OutreachReplyIntent | string): BadgeTone {
  switch (intent) {
    case 'interested':
      return 'emerald';
    case 'pricing':
      return 'blue';
    case 'later':
      return 'amber';
    case 'unsubscribe':
    case 'objection':
      return 'crimson';
    default:
      return 'neutral';
  }
}

function scoreTone(score: number): BadgeTone {
  if (score >= 75) return 'emerald';
  if (score >= 45) return 'amber';
  return 'crimson';
}

function channelLabel(channel: OutreachChannel): string {
  switch (channel) {
    case 'instagram_dm':
      return 'Instagram DM';
    case 'linkedin_dm':
      return 'LinkedIn DM';
    case 'whatsapp_script':
      return 'WhatsApp';
    case 'multi':
      return 'Multi-Channel';
    default:
      return 'Email';
  }
}

function buildProfileUrl(
  channel: Exclude<OutreachChannel, 'multi'>,
  lead: OutreachLeadDTO | undefined,
): string | null {
  if (!lead) return null;
  if (channel === 'instagram_dm' && lead.instagramHandle) {
    const clean = lead.instagramHandle.trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/$/, '');
    return clean ? `https://instagram.com/${encodeURIComponent(clean)}` : null;
  }
  if (channel === 'linkedin_dm' && lead.linkedinUrl) {
    const raw = lead.linkedinUrl.trim();
    return raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
  }
  if (channel === 'whatsapp_script' && lead.phone) {
    const digits = lead.phone.replace(/[^\d]/g, '');
    return digits.length >= 7 ? `https://wa.me/${digits}` : null;
  }
  return null;
}

function ensureHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function SuccessBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-sm text-[#065F46]">
      <div className="flex items-start gap-2">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
        <span className="min-w-0 break-words">{message}</span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notice"
          className="shrink-0 text-[#065F46]/80 hover:text-[#065F46]"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

interface LeadFormState {
  companyName: string;
  contactName: string;
  contactTitle: string;
  email: string;
  phone: string;
  websiteUrl: string;
  instagramHandle: string;
  linkedinUrl: string;
  city: string;
  country: string;
  segment: OutreachSegment;
  campaignId: string;
  notes: string;
}

const EMPTY_LEAD_FORM: LeadFormState = {
  companyName: '',
  contactName: '',
  contactTitle: '',
  email: '',
  phone: '',
  websiteUrl: '',
  instagramHandle: '',
  linkedinUrl: '',
  city: '',
  country: 'India',
  segment: 'local_business',
  campaignId: '',
  notes: '',
};

interface CampaignFormState {
  name: string;
  skillId: string;
  segment: OutreachSegment;
  sendMode: OutreachSendMode;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  dailyLimit: string;
  sendWindowStartHour: string;
  sendWindowEndHour: string;
  timezone: string;
}

const EMPTY_CAMPAIGN_FORM: CampaignFormState = {
  name: '',
  skillId: '',
  segment: 'local_business',
  sendMode: 'approval_required',
  fromName: 'Avunor Studio',
  fromEmail: '',
  replyToEmail: '',
  dailyLimit: '25',
  sendWindowStartHour: '9',
  sendWindowEndHour: '19',
  timezone: 'Asia/Kolkata',
};

interface SkillFormState {
  name: string;
  segment: OutreachSegment;
  channel: OutreachChannel;
  description: string;
  systemPrompt: string;
  portfolioLinksText: string;
  sequenceSteps: OutreachSkillStep[];
}

const DEFAULT_STEP: OutreachSkillStep = {
  stepNumber: 1,
  dayOffset: 0,
  channel: 'email',
  goal: 'First touch with a specific audit observation',
  subjectHint: 'Quick idea for {{companyName}}',
  instructions: 'Lead with 1 concrete finding from their website audit, keep under 90 words, and end with a low-friction question.',
};

const EMPTY_SKILL_FORM: SkillFormState = {
  name: '',
  segment: 'local_business',
  channel: 'multi',
  description: '',
  systemPrompt:
    'Write concise, founder-to-founder outreach with zero fluff. Reference concrete audit findings when available. Never fabricate metrics.',
  portfolioLinksText: '',
  sequenceSteps: [{ ...DEFAULT_STEP }],
};

interface QuoteItemDraft {
  description: string;
  amountMajor: string;
  currency: 'INR' | 'USD';
}

export function OutreachPage() {
  const { can } = usePermissions();
  const canView = can('outreach.view');
  const canManage = can('outreach.manage');
  const canSend = can('outreach.send');
  const canManageSkills = can('outreach.skills');
  const canCreateClient = can('clients.create');

  const [activeTab, setActiveTab] = useState<OutreachTab>('leads');
  const [overview, setOverview] = useState<OutreachOverviewDTO>(DEFAULT_OVERVIEW);
  const [config, setConfig] = useState<OutreachConfigDTO>(DEFAULT_CONFIG);
  const [skills, setSkills] = useState<OutreachSkillDTO[]>([]);
  const [campaigns, setCampaigns] = useState<OutreachCampaignDTO[]>([]);
  const [leads, setLeads] = useState<OutreachLeadDTO[]>([]);
  const [messages, setMessages] = useState<OutreachMessageDTO[]>([]);
  const [suppressions, setSuppressions] = useState<OutreachSuppressionDTO[]>([]);
  const [discoveryRuns, setDiscoveryRuns] = useState<OutreachDiscoveryRunDTO[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [leadSegmentFilter, setLeadSegmentFilter] = useState<OutreachSegment | ''>('');
  const [leadStageFilter, setLeadStageFilter] = useState<OutreachLeadStage | ''>('');
  const [leadSearch, setLeadSearch] = useState('');
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [emailQueueFilter, setEmailQueueFilter] = useState<EmailQueueFilter>('pending');
  const [dmChannelFilter, setDmChannelFilter] = useState<DmChannelFilter>('all');

  // Busy states
  const [auditingLeadId, setAuditingLeadId] = useState<string | null>(null);
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [pushingSellbird, setPushingSellbird] = useState(false);
  const [runningDrip, setRunningDrip] = useState(false);
  const [ignoreWindow, setIgnoreWindow] = useState(false);
  const [dripResult, setDripResult] = useState<OutreachDripRunResult | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Add/Edit Lead Modal
  const [leadModalOpen, setLeadModalOpen] = useState(false);
  const [leadForm, setLeadForm] = useState<LeadFormState>(EMPTY_LEAD_FORM);
  const [leadSaving, setLeadSaving] = useState(false);

  // Audit Details Modal
  const [auditModalLead, setAuditModalLead] = useState<OutreachLeadDTO | null>(null);

  // Run Skill Modal
  const [runSkillLead, setRunSkillLead] = useState<OutreachLeadDTO | null>(null);
  const [runSkillId, setRunSkillId] = useState('');
  const [runSkillCampaignId, setRunSkillCampaignId] = useState('');
  const [generatingSeq, setGeneratingSeq] = useState(false);

  // Log Reply Modal
  const [replyLead, setReplyLead] = useState<OutreachLeadDTO | null>(null);
  const [replyText, setReplyText] = useState('');
  const [replyRunAi, setReplyRunAi] = useState(true);
  const [replySaving, setReplySaving] = useState(false);
  const [replyAnalysis, setReplyAnalysis] = useState<OutreachReplyAnalysis | null>(null);
  const [replyCancelledCount, setReplyCancelledCount] = useState<number | null>(null);

  // Convert Lead Modal
  const [convertLead, setConvertLead] = useState<OutreachLeadDTO | null>(null);
  const [createDraftQuote, setCreateDraftQuote] = useState(true);
  const [quoteTitle, setQuoteTitle] = useState('');
  const [quoteItems, setQuoteItems] = useState<QuoteItemDraft[]>([]);
  const [converting, setConverting] = useState(false);

  // Delete Lead Modal
  const [deleteLeadTarget, setDeleteLeadTarget] = useState<OutreachLeadDTO | null>(null);
  const [deletingLead, setDeletingLead] = useState(false);

  // Discover & Import tab state
  const [discoverQuery, setDiscoverQuery] = useState('');
  const [discoverLocation, setDiscoverLocation] = useState('');
  const [discoverSegment, setDiscoverSegment] = useState<OutreachSegment>('local_business');
  const [discoverCampaignId, setDiscoverCampaignId] = useState('');
  const [discoverLimit, setDiscoverLimit] = useState('15');
  const [discovering, setDiscovering] = useState(false);
  const [discoverResult, setDiscoverResult] = useState<OutreachDiscoverResponse | null>(null);

  const [csvText, setCsvText] = useState('');
  const [csvSegment, setCsvSegment] = useState<OutreachSegment>('local_business');
  const [csvCampaignId, setCsvCampaignId] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvResult, setCsvResult] = useState<OutreachImportCsvResponse | null>(null);
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  const [sellbirdFeedback, setSellbirdFeedback] = useState<{ ok: boolean; detail: string } | null>(null);

  // Campaign Modal
  const [campaignModalOpen, setCampaignModalOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<OutreachCampaignDTO | null>(null);
  const [campaignForm, setCampaignForm] = useState<CampaignFormState>(EMPTY_CAMPAIGN_FORM);
  const [campaignSaving, setCampaignSaving] = useState(false);

  // Message Edit Modal
  const [editingMessage, setEditingMessage] = useState<OutreachMessageDTO | null>(null);
  const [editMsgSubject, setEditMsgSubject] = useState('');
  const [editMsgBody, setEditMsgBody] = useState('');
  const [msgSaving, setMsgSaving] = useState(false);

  // Skill Modal
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<OutreachSkillDTO | null>(null);
  const [skillForm, setSkillForm] = useState<SkillFormState>(EMPTY_SKILL_FORM);
  const [skillSaving, setSkillSaving] = useState(false);

  // Suppression form
  const [suppEmail, setSuppEmail] = useState('');
  const [suppDomain, setSuppDomain] = useState('');
  const [suppReason, setSuppReason] = useState('manual_dnc');
  const [suppNotes, setSuppNotes] = useState('');
  const [suppSaving, setSuppSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        ovRes,
        skillsRes,
        campaignsRes,
        leadsRes,
        messagesRes,
        suppRes,
        runsRes,
      ] = await Promise.all([
        outreachApi.getOverview(),
        outreachApi.listSkills(),
        outreachApi.listCampaigns(),
        outreachApi.listLeads(),
        outreachApi.listMessages(),
        outreachApi.listSuppressions(),
        outreachApi.listDiscoveryRuns(),
      ]);
      setOverview(ovRes.overview);
      setConfig(ovRes.config);
      setSkills(skillsRes.skills);
      setCampaigns(campaignsRes.campaigns);
      setLeads(leadsRes.leads);
      setMessages(messagesRes.messages);
      setSuppressions(suppRes.suppressions);
      setDiscoveryRuns(runsRes.runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load outreach workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshOverviewAndLeads = useCallback(async () => {
    const [ovRes, leadsRes, campaignsRes] = await Promise.all([
      outreachApi.getOverview(),
      outreachApi.listLeads(),
      outreachApi.listCampaigns(),
    ]);
    setOverview(ovRes.overview);
    setConfig(ovRes.config);
    setLeads(leadsRes.leads);
    setCampaigns(campaignsRes.campaigns);
  }, []);

  useEffect(() => {
    if (!canView) return;
    void loadAll();
  }, [canView, loadAll]);

  const leadById = useMemo(() => {
    const map = new Map<string, OutreachLeadDTO>();
    for (const l of leads) map.set(l.id, l);
    return map;
  }, [leads]);

  const filteredLeads = useMemo(() => {
    const q = leadSearch.trim().toLowerCase();
    return leads.filter((lead) => {
      if (leadSegmentFilter && lead.segment !== leadSegmentFilter) return false;
      if (leadStageFilter && lead.stage !== leadStageFilter) return false;
      if (q) {
        const hay = [
          lead.companyName,
          lead.contactName,
          lead.email,
          lead.city,
          lead.country,
          lead.websiteUrl,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, leadSegmentFilter, leadStageFilter, leadSearch]);

  const emailMessages = useMemo(
    () => messages.filter((m) => m.channel === 'email'),
    [messages],
  );

  const filteredEmailMessages = useMemo(() => {
    return emailMessages.filter((m) => {
      if (emailQueueFilter === 'all') return true;
      if (emailQueueFilter === 'pending') return m.status === 'draft';
      return m.status === emailQueueFilter;
    });
  }, [emailMessages, emailQueueFilter]);

  const dmMessages = useMemo(() => {
    return messages.filter((m) => {
      if (m.channel === 'email') return false;
      if (dmChannelFilter !== 'all' && m.channel !== dmChannelFilter) return false;
      return true;
    });
  }, [messages, dmChannelFilter]);

  const dailyCapTotal = useMemo(() => {
    const active = campaigns.filter((c) => c.status === 'active');
    if (active.length === 0) return 0;
    return active.reduce((sum, c) => sum + c.dailyLimit, 0);
  }, [campaigns]);

  const copyText = async (text: string, id: string, label = 'Copied to clipboard.') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setNotice(label);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      setError('Clipboard access failed. Please copy the text manually.');
    }
  };

  // Lead handlers
  const handleCreateLead = async () => {
    if (!leadForm.companyName.trim()) {
      setError('Company name is required.');
      return;
    }
    setLeadSaving(true);
    setError(null);
    try {
      const res = await outreachApi.createLead({
        companyName: leadForm.companyName.trim(),
        contactName: leadForm.contactName.trim() || null,
        contactTitle: leadForm.contactTitle.trim() || null,
        email: leadForm.email.trim() || null,
        phone: leadForm.phone.trim() || null,
        websiteUrl: leadForm.websiteUrl.trim() || null,
        instagramHandle: leadForm.instagramHandle.trim() || null,
        linkedinUrl: leadForm.linkedinUrl.trim() || null,
        city: leadForm.city.trim() || null,
        country: leadForm.country.trim() || null,
        segment: leadForm.segment,
        campaignId: leadForm.campaignId || null,
        notes: leadForm.notes.trim() || null,
      });
      setLeads((prev) => [res.lead, ...prev]);
      setLeadModalOpen(false);
      setLeadForm(EMPTY_LEAD_FORM);
      setNotice(`Added lead "${res.lead.companyName}".`);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add lead.');
    } finally {
      setLeadSaving(false);
    }
  };

  const handleAuditLead = async (lead: OutreachLeadDTO) => {
    if (!lead.websiteUrl) {
      setError(`"${lead.companyName}" has no website URL to audit.`);
      return;
    }
    setAuditingLeadId(lead.id);
    setError(null);
    try {
      const res = await outreachApi.auditLead(lead.id);
      setLeads((prev) => prev.map((l) => (l.id === lead.id ? res.lead : l)));
      setAuditModalLead(res.lead);
      setNotice(`Audited ${res.lead.companyName} — Score ${res.lead.aiScore}/100.`);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Website audit failed.');
    } finally {
      setAuditingLeadId(null);
    }
  };

  const openRunSkillModal = (lead: OutreachLeadDTO) => {
    setRunSkillLead(lead);
    const matchingSkill =
      skills.find((s) => s.isActive && s.segment === lead.segment) ??
      skills.find((s) => s.isActive) ??
      skills[0];
    setRunSkillId(matchingSkill?.id ?? '');
    setRunSkillCampaignId(lead.campaignId ?? '');
  };

  const handleGenerateSequence = async () => {
    if (!runSkillLead || !runSkillId) {
      setError('Select an outreach skill to generate messages.');
      return;
    }
    setGeneratingSeq(true);
    setError(null);
    try {
      const res = await outreachApi.generateSequence(runSkillLead.id, {
        skillId: runSkillId,
        campaignId: runSkillCampaignId || undefined,
      });
      setMessages((prev) => [...res.messages, ...prev]);
      await refreshOverviewAndLeads();
      const providerLabel =
        res.usedProvider === 'gemini'
          ? 'Gemini'
          : res.usedProvider === 'openai'
            ? 'ChatGPT'
            : 'Template fallback';
      setNotice(
        `Generated ${res.messages.length} outreach message${res.messages.length === 1 ? '' : 's'} for ${runSkillLead.companyName} using ${providerLabel}.`,
      );
      setRunSkillLead(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate sequence.');
    } finally {
      setGeneratingSeq(false);
    }
  };

  const openReplyModal = (lead: OutreachLeadDTO) => {
    setReplyLead(lead);
    setReplyText(lead.lastReplyText ?? '');
    setReplyRunAi(true);
    setReplyAnalysis(null);
    setReplyCancelledCount(null);
  };

  const handleLogReply = async () => {
    if (!replyLead || !replyText.trim()) {
      setError('Paste the prospect reply text first.');
      return;
    }
    setReplySaving(true);
    setError(null);
    try {
      const res = await outreachApi.logReply(replyLead.id, {
        replyText: replyText.trim(),
        runAiClassifier: replyRunAi,
      });
      setLeads((prev) => prev.map((l) => (l.id === replyLead.id ? res.lead : l)));
      setReplyLead(res.lead);
      setReplyCancelledCount(res.cancelledCount);
      setReplyAnalysis(res.analysis ?? null);
      const msgsRes = await outreachApi.listMessages();
      setMessages(msgsRes.messages);
      const ovRes = await outreachApi.getOverview();
      setOverview(ovRes.overview);
      setNotice(
        `Reply logged for ${res.lead.companyName}. Cancelled ${res.cancelledCount} queued follow-up${res.cancelledCount === 1 ? '' : 's'}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to log reply.');
    } finally {
      setReplySaving(false);
    }
  };

  const openConvertModal = (lead: OutreachLeadDTO, suggested?: OutreachReplyAnalysis | null) => {
    setConvertLead(lead);
    setCreateDraftQuote(true);
    setQuoteTitle(suggested?.suggestedQuoteTitle || `${lead.companyName} — Studio Proposal`);
    if (suggested?.suggestedQuoteItems?.length) {
      setQuoteItems(
        suggested.suggestedQuoteItems.map((item) => ({
          description: item.description,
          amountMajor: String(item.amountMajor),
          currency: item.currency,
        })),
      );
    } else {
      setQuoteItems([
        {
          description:
            lead.segment === 'local_business'
              ? 'Website Redesign & Conversion Optimization'
              : 'Product Design & Engineering Sprint',
          amountMajor: lead.segment === 'local_business' ? '45000' : '2500',
          currency: lead.segment === 'local_business' ? 'INR' : 'USD',
        },
      ]);
    }
  };

  const handleConvertLead = async () => {
    if (!convertLead) return;
    setConverting(true);
    setError(null);
    try {
      const parsedItems = quoteItems
        .filter((it) => it.description.trim() && Number(it.amountMajor) > 0)
        .map((it) => ({
          description: it.description.trim(),
          amountMajor: Number(it.amountMajor),
          currency: it.currency,
        }));
      const res = await outreachApi.convertLead(convertLead.id, {
        createDraftQuote,
        quoteTitle: createDraftQuote ? quoteTitle.trim() || undefined : undefined,
        quoteItems: createDraftQuote && parsedItems.length > 0 ? parsedItems : undefined,
      });
      setLeads((prev) => prev.map((l) => (l.id === convertLead.id ? res.lead : l)));
      setConvertLead(null);
      setReplyLead(null);
      setNotice(
        res.documentId
          ? `Converted ${res.lead.companyName} to a Client and created a draft quote.`
          : `Converted ${res.lead.companyName} to a Client.`,
      );
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to convert lead.');
    } finally {
      setConverting(false);
    }
  };

  const handleDeleteLead = async () => {
    if (!deleteLeadTarget) return;
    setDeletingLead(true);
    setError(null);
    try {
      await outreachApi.deleteLead(deleteLeadTarget.id);
      setLeads((prev) => prev.filter((l) => l.id !== deleteLeadTarget.id));
      setSelectedLeadIds((prev) => prev.filter((id) => id !== deleteLeadTarget.id));
      setNotice(`Deleted lead "${deleteLeadTarget.companyName}".`);
      setDeleteLeadTarget(null);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete lead.');
    } finally {
      setDeletingLead(false);
    }
  };

  const handleExportSellbirdCsv = async () => {
    setExportingCsv(true);
    setError(null);
    try {
      await outreachApi.downloadSellbirdCsv();
      setNotice('Downloaded Sellbird-compatible leads CSV.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export Sellbird CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handlePushSellbird = async () => {
    const rawIds = selectedLeadIds.length > 0 ? selectedLeadIds : filteredLeads.map((l) => l.id);
    const ids = rawIds.slice(0, 200);
    if (ids.length === 0) {
      setError('No leads available to push to Sellbird.');
      return;
    }
    setPushingSellbird(true);
    setSellbirdFeedback(null);
    setError(null);
    try {
      const res = await outreachApi.pushSellbird(ids);
      setSellbirdFeedback({ ok: res.ok, detail: res.detail });
      if (res.ok) {
        setNotice(`Pushed ${res.pushed} lead${res.pushed === 1 ? '' : 's'} to Sellbird.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to push leads to Sellbird.');
    } finally {
      setPushingSellbird(false);
    }
  };

  // Discover & CSV Import
  const handleDiscover = async () => {
    if (!discoverQuery.trim()) {
      setError('Enter a niche or search query first.');
      return;
    }
    setDiscovering(true);
    setDiscoverResult(null);
    setError(null);
    try {
      const limitNum = Number.parseInt(discoverLimit, 10);
      const res = await outreachApi.discoverLeads({
        query: discoverQuery.trim(),
        location: discoverLocation.trim() || undefined,
        segment: discoverSegment,
        limit: Number.isFinite(limitNum) && limitNum > 0 ? Math.min(limitNum, 25) : 15,
        campaignId: discoverCampaignId || undefined,
      });
      setDiscoverResult(res);
      if (res.imported.length > 0) {
        await refreshOverviewAndLeads();
        setNotice(`Imported ${res.imported.length} new leads from discovery.`);
      }
      const runsRes = await outreachApi.listDiscoveryRuns();
      setDiscoveryRuns(runsRes.runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lead discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  const handleCsvFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setCsvText(text);
      setNotice(`Loaded "${file.name}" (${text.split(/\r?\n/).filter(Boolean).length} lines).`);
    } catch {
      setError('Could not read the selected CSV file.');
    } finally {
      event.target.value = '';
    }
  };

  const handleImportCsv = async () => {
    if (!csvText.trim()) {
      setError('Paste CSV text or upload a .csv file first.');
      return;
    }
    setImportingCsv(true);
    setCsvResult(null);
    setError(null);
    try {
      const res = await outreachApi.importCsv({
        csvText: csvText.trim(),
        defaultSegment: csvSegment,
        campaignId: csvCampaignId || undefined,
      });
      setCsvResult(res);
      await refreshOverviewAndLeads();
      const runsRes = await outreachApi.listDiscoveryRuns();
      setDiscoveryRuns(runsRes.runs);
      setNotice(`CSV import finished: ${res.imported.length} imported.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setImportingCsv(false);
    }
  };

  // Campaign handlers
  const openCreateCampaign = () => {
    setEditingCampaign(null);
    setCampaignForm({
      ...EMPTY_CAMPAIGN_FORM,
      fromEmail: config.outreachFromEmail ?? config.fallbackFromEmail,
      skillId: skills[0]?.id ?? '',
    });
    setCampaignModalOpen(true);
  };

  const openEditCampaign = (c: OutreachCampaignDTO) => {
    setEditingCampaign(c);
    setCampaignForm({
      name: c.name,
      skillId: c.skillId ?? '',
      segment: c.segment,
      sendMode: c.sendMode,
      fromName: c.fromName ?? 'Avunor Studio',
      fromEmail: c.fromEmail ?? '',
      replyToEmail: c.replyToEmail ?? '',
      dailyLimit: String(c.dailyLimit),
      sendWindowStartHour: String(c.sendWindowStartHour),
      sendWindowEndHour: String(c.sendWindowEndHour),
      timezone: c.timezone || 'Asia/Kolkata',
    });
    setCampaignModalOpen(true);
  };

  const handleSaveCampaign = async () => {
    if (!campaignForm.name.trim()) {
      setError('Campaign name is required.');
      return;
    }
    setCampaignSaving(true);
    setError(null);
    try {
      const payload = {
        name: campaignForm.name.trim(),
        skillId: campaignForm.skillId || null,
        segment: campaignForm.segment,
        sendMode: campaignForm.sendMode,
        fromName: campaignForm.fromName.trim() || null,
        fromEmail: campaignForm.fromEmail.trim() || null,
        replyToEmail: campaignForm.replyToEmail.trim() || null,
        dailyLimit: Math.min(100, Math.max(1, Number.parseInt(campaignForm.dailyLimit, 10) || 25)),
        sendWindowStartHour: (() => {
          const parsed = Number.parseInt(campaignForm.sendWindowStartHour, 10);
          return Math.min(23, Math.max(0, Number.isFinite(parsed) ? parsed : 9));
        })(),
        sendWindowEndHour: (() => {
          const parsed = Number.parseInt(campaignForm.sendWindowEndHour, 10);
          return Math.min(23, Math.max(0, Number.isFinite(parsed) ? parsed : 19));
        })(),
        timezone: campaignForm.timezone.trim() || 'Asia/Kolkata',
      };
      if (editingCampaign) {
        const res = await outreachApi.updateCampaign(editingCampaign.id, payload);
        setCampaigns((prev) => prev.map((c) => (c.id === editingCampaign.id ? res.campaign : c)));
        setNotice(`Updated campaign "${res.campaign.name}".`);
      } else {
        const res = await outreachApi.createCampaign(payload);
        setCampaigns((prev) => [res.campaign, ...prev]);
        setNotice(`Created campaign "${res.campaign.name}".`);
      }
      setCampaignModalOpen(false);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save campaign.');
    } finally {
      setCampaignSaving(false);
    }
  };

  const handleToggleCampaignStatus = async (c: OutreachCampaignDTO) => {
    const nextStatus: OutreachCampaignStatus = c.status === 'active' ? 'paused' : 'active';
    setBusyCampaignId(c.id);
    setError(null);
    try {
      const res = await outreachApi.updateCampaign(c.id, { status: nextStatus });
      setCampaigns((prev) => prev.map((item) => (item.id === c.id ? res.campaign : item)));
      setNotice(`Campaign "${res.campaign.name}" is now ${nextStatus}.`);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update campaign status.');
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleToggleSendMode = async (c: OutreachCampaignDTO) => {
    const nextMode: OutreachSendMode =
      c.sendMode === 'auto_send' ? 'approval_required' : 'auto_send';
    setBusyCampaignId(c.id);
    setError(null);
    try {
      const res = await outreachApi.updateCampaign(c.id, { sendMode: nextMode });
      setCampaigns((prev) => prev.map((item) => (item.id === c.id ? res.campaign : item)));
      setNotice(
        `Switched "${res.campaign.name}" to ${nextMode === 'auto_send' ? 'Auto-Send' : 'Approval Required'}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch send mode.');
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleDeleteCampaign = async (c: OutreachCampaignDTO) => {
    setBusyCampaignId(c.id);
    setError(null);
    try {
      await outreachApi.deleteCampaign(c.id);
      setCampaigns((prev) => prev.filter((item) => item.id !== c.id));
      setNotice(`Deleted campaign "${c.name}".`);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete campaign.');
    } finally {
      setBusyCampaignId(null);
    }
  };

  // Message handlers
  const handleApproveMessage = async (msg: OutreachMessageDTO) => {
    setBusyMessageId(msg.id);
    setError(null);
    try {
      const res = await outreachApi.approveMessage(msg.id);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.message : m)));
      setNotice('Email approved and queued for drip sending.');
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve message.');
    } finally {
      setBusyMessageId(null);
    }
  };

  const handleMarkMessageSent = async (msg: OutreachMessageDTO) => {
    setBusyMessageId(msg.id);
    setError(null);
    try {
      const res = await outreachApi.markMessageSent(msg.id);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.message : m)));
      setNotice(`Marked ${channelLabel(msg.channel)} script as sent.`);
      void refreshOverviewAndLeads().catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark message as sent.');
    } finally {
      setBusyMessageId(null);
    }
  };

  const handleDeleteMessage = async (msg: OutreachMessageDTO) => {
    setBusyMessageId(msg.id);
    setError(null);
    try {
      await outreachApi.deleteMessage(msg.id);
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setNotice('Message deleted.');
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete message.');
    } finally {
      setBusyMessageId(null);
    }
  };

  const openEditMessage = (msg: OutreachMessageDTO) => {
    setEditingMessage(msg);
    setEditMsgSubject(msg.subject ?? '');
    setEditMsgBody(msg.bodyText);
  };

  const handleSaveMessage = async () => {
    if (!editingMessage || !editMsgBody.trim()) {
      setError('Message body cannot be empty.');
      return;
    }
    setMsgSaving(true);
    setError(null);
    try {
      const res = await outreachApi.updateMessage(editingMessage.id, {
        subject: editingMessage.channel === 'email' ? editMsgSubject.trim() || null : null,
        bodyText: editMsgBody.trim(),
      });
      setMessages((prev) => prev.map((m) => (m.id === editingMessage.id ? res.message : m)));
      setEditingMessage(null);
      setNotice('Updated message draft.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update message.');
    } finally {
      setMsgSaving(false);
    }
  };

  const handleRunDrip = async () => {
    setRunningDrip(true);
    setDripResult(null);
    setError(null);
    try {
      const res = await outreachApi.runDrip({ ignoreWindow });
      setDripResult(res.result);
      const msgsRes = await outreachApi.listMessages();
      setMessages(msgsRes.messages);
      await refreshOverviewAndLeads();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Drip runner failed.');
    } finally {
      setRunningDrip(false);
    }
  };

  // Skill handlers
  const openCreateSkill = () => {
    setEditingSkill(null);
    setSkillForm({
      ...EMPTY_SKILL_FORM,
      sequenceSteps: [{ ...DEFAULT_STEP }],
    });
    setSkillModalOpen(true);
  };

  const openEditSkill = (skill: OutreachSkillDTO) => {
    setEditingSkill(skill);
    setSkillForm({
      name: skill.name,
      segment: skill.segment,
      channel: skill.channel,
      description: skill.description ?? '',
      systemPrompt: skill.systemPrompt,
      portfolioLinksText: skill.portfolioLinks.join('\n'),
      sequenceSteps:
        skill.sequenceSteps.length > 0
          ? skill.sequenceSteps.map((s) => ({ ...s }))
          : [{ ...DEFAULT_STEP }],
    });
    setSkillModalOpen(true);
  };

  const handleSaveSkill = async () => {
    if (!skillForm.name.trim() || !skillForm.systemPrompt.trim()) {
      setError('Skill name and system prompt are required.');
      return;
    }
    setSkillSaving(true);
    setError(null);
    try {
      const portfolioLinks = skillForm.portfolioLinksText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const sequenceSteps = skillForm.sequenceSteps.map((s, idx) => ({
        stepNumber: s.stepNumber || idx + 1,
        dayOffset: Number.isFinite(s.dayOffset) ? Math.max(0, s.dayOffset) : idx * 3,
        channel: s.channel,
        goal: s.goal.trim() || `Step ${idx + 1}`,
        instructions: s.instructions.trim() || 'Follow up concisely.',
        subjectHint: s.subjectHint?.trim() || undefined,
      }));
      const payload = {
        name: skillForm.name.trim(),
        segment: skillForm.segment,
        channel: skillForm.channel,
        description: skillForm.description.trim() || null,
        systemPrompt: skillForm.systemPrompt.trim(),
        portfolioLinks,
        sequenceSteps,
      };
      if (editingSkill) {
        const res = await outreachApi.updateSkill(editingSkill.id, payload);
        setSkills((prev) => prev.map((s) => (s.id === editingSkill.id ? res.skill : s)));
        setNotice(`Updated skill "${res.skill.name}".`);
      } else {
        const res = await outreachApi.createSkill(payload);
        setSkills((prev) => [res.skill, ...prev]);
        setNotice(`Created skill "${res.skill.name}".`);
      }
      setSkillModalOpen(false);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save skill.');
    } finally {
      setSkillSaving(false);
    }
  };

  const handleDeleteSkill = async (skill: OutreachSkillDTO) => {
    setError(null);
    try {
      await outreachApi.deleteSkill(skill.id);
      setSkills((prev) => prev.filter((s) => s.id !== skill.id));
      setNotice(`Deleted skill "${skill.name}".`);
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete skill.');
    }
  };

  const updateSkillStep = (index: number, patch: Partial<OutreachSkillStep>) => {
    setSkillForm((prev) => ({
      ...prev,
      sequenceSteps: prev.sequenceSteps.map((step, i) => (i === index ? { ...step, ...patch } : step)),
    }));
  };

  const addSkillStep = () => {
    setSkillForm((prev) => {
      const last = prev.sequenceSteps[prev.sequenceSteps.length - 1];
      return {
        ...prev,
        sequenceSteps: [
          ...prev.sequenceSteps,
          {
            stepNumber: prev.sequenceSteps.length + 1,
            dayOffset: last ? last.dayOffset + 3 : 0,
            channel: 'email',
            goal: 'Follow-up value nudge',
            subjectHint: 'Re: {{companyName}}',
            instructions: 'Keep under 60 words, reference the previous note, and offer a simple yes/no CTA.',
          },
        ],
      };
    });
  };

  const removeSkillStep = (index: number) => {
    setSkillForm((prev) => ({
      ...prev,
      sequenceSteps: prev.sequenceSteps
        .filter((_, i) => i !== index)
        .map((s, i) => ({ ...s, stepNumber: i + 1 })),
    }));
  };

  // Suppression handlers
  const handleAddSuppression = async () => {
    if (!suppEmail.trim() && !suppDomain.trim()) {
      setError('Enter an email address or domain to suppress.');
      return;
    }
    setSuppSaving(true);
    setError(null);
    try {
      const res = await outreachApi.createSuppression({
        email: suppEmail.trim() || undefined,
        domain: suppDomain.trim() || undefined,
        reason: suppReason,
        notes: suppNotes.trim() || undefined,
      });
      setSuppressions((prev) => [res.suppression, ...prev]);
      setSuppEmail('');
      setSuppDomain('');
      setSuppNotes('');
      setNotice('Added entry to Do-Not-Contact suppression list.');
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add suppression.');
    } finally {
      setSuppSaving(false);
    }
  };

  const handleDeleteSuppression = async (entry: OutreachSuppressionDTO) => {
    setError(null);
    try {
      await outreachApi.deleteSuppression(entry.id);
      setSuppressions((prev) => prev.filter((s) => s.id !== entry.id));
      setNotice('Removed suppression entry.');
      void outreachApi.getOverview().then((r) => setOverview(r.overview)).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove suppression.');
    }
  };

  const toggleLeadSelection = (id: string) => {
    setSelectedLeadIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredLeads.map((l) => l.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedLeadIds.includes(id));
    if (allSelected) {
      setSelectedLeadIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedLeadIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  if (!canView) {
    return (
      <AccessDenied
        permission="outreach.view"
        title="Outreach workspace restricted"
        description="Your role does not have permission to view automated outreach leads, campaigns, or skills."
      />
    );
  }

  const tabs: ReadonlyArray<{ id: OutreachTab; label: string; count?: number }> = [
    { id: 'leads', label: 'Leads Pipeline', count: overview.totalLeads },
    { id: 'discover', label: 'Discover & Import' },
    {
      id: 'campaigns',
      label: 'Campaigns & Email Queue',
      count: overview.pendingApprovalMessages > 0 ? overview.pendingApprovalMessages : undefined,
    },
    { id: 'dms', label: 'DM & WhatsApp Scripts', count: dmMessages.length || undefined },
    { id: 'skills', label: 'Outreach Skills', count: skills.length || undefined },
    { id: 'deliverability', label: 'Deliverability & DNC', count: overview.suppressedCount || undefined },
  ];

  const auditData: OutreachAuditSummary | null = auditModalLead?.auditSummary ?? null;

  return (
    <div className="min-w-0">
      <PageHeader
        title="Outreach & Skills Engine"
        description="Discover leads, audit prospect sites, generate AI sequences, approve drips, and convert replies into clients & quotes."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadAll()}
              disabled={loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleExportSellbirdCsv()}
              disabled={exportingCsv}
            >
              <Download className="h-3.5 w-3.5" />
              {exportingCsv ? 'Exporting…' : 'Export Sellbird CSV'}
            </Button>
            {canManage ? (
              <Button
                size="sm"
                onClick={() => {
                  setLeadForm(EMPTY_LEAD_FORM);
                  setLeadModalOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Lead
              </Button>
            ) : null}
          </>
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      {notice ? <SuccessBanner message={notice} onDismiss={() => setNotice(null)} /> : null}

      {/* KPI Strip */}
      <section className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Total Leads"
          value={String(overview.totalLeads)}
          hint={`${overview.activeCampaigns} active campaign${overview.activeCampaigns === 1 ? '' : 's'}`}
        />
        <StatTile
          label="Audited"
          value={String(overview.auditedLeads)}
          hint={`${overview.queuedMessages} queued · ${overview.pendingApprovalMessages} pending`}
          tone={overview.auditedLeads > 0 ? 'emerald' : 'default'}
        />
        <StatTile
          label="Emails Sent Today"
          value={dailyCapTotal > 0 ? `${overview.sentToday} / ${dailyCapTotal}` : String(overview.sentToday)}
          hint={`${overview.totalSent} total sent`}
          tone={dailyCapTotal > 0 && overview.sentToday >= dailyCapTotal ? 'amber' : 'default'}
        />
        <StatTile
          label="Replies & Converted"
          value={`${overview.repliedLeads} / ${overview.convertedClients}`}
          hint={`${overview.interestedLeads} interested`}
          tone={overview.convertedClients > 0 ? 'emerald' : 'default'}
        />
      </section>

      {/* Scrollable Pill Tabs */}
      <div className="mb-5 -mx-3.5 overflow-x-auto px-3.5 sm:mx-0 sm:px-0">
        <div
          role="tablist"
          aria-label="Outreach sections"
          className="inline-flex min-w-full gap-1.5 rounded-[10px] border border-[#E5E5E0] bg-white p-1.5 sm:min-w-0"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-[#18181B] text-white'
                    : 'text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827]',
                )}
              >
                {tab.label}
                {typeof tab.count === 'number' ? (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                      active ? 'bg-white/20 text-white' : 'bg-[#F4F4F1] text-[#3F3F46]',
                    )}
                  >
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* TAB 1: LEADS PIPELINE                                              */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'leads' ? (
        <div className="space-y-4">
          <Card className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]" />
                <input
                  type="search"
                  value={leadSearch}
                  onChange={(e) => setLeadSearch(e.target.value)}
                  placeholder="Search company, contact, email, city…"
                  className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white pl-9 pr-3 text-base text-[#111827] placeholder:text-[#A1A1AA] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by segment"
                  value={leadSegmentFilter}
                  onChange={(e) => setLeadSegmentFilter(e.target.value as OutreachSegment | '')}
                  className="h-10 rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-base text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
                >
                  <option value="">All Segments</option>
                  {SEGMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {selectedLeadIds.length > 0 && canManage ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePushSellbird()}
                    disabled={pushingSellbird}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Push {selectedLeadIds.length} to Sellbird
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <div className="inline-flex gap-1.5 pb-0.5">
                {LEAD_STAGE_PILLS.map((pill) => {
                  const active = leadStageFilter === pill.value;
                  return (
                    <button
                      key={pill.value || 'all'}
                      type="button"
                      onClick={() => setLeadStageFilter(pill.value)}
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                        active
                          ? 'border-[#18181B] bg-[#18181B] text-white'
                          : 'border-[#E5E5E0] bg-[#FAFAF8] text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827]',
                      )}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>

          {loading ? (
            <Card className="py-12 text-center text-sm text-[#52525B]">Loading leads pipeline…</Card>
          ) : filteredLeads.length === 0 ? (
            <EmptyState
              title="No matching leads"
              description="Add a lead manually, import a CSV, or run niche & city discovery to populate your pipeline."
              action={
                canManage ? (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => {
                        setLeadForm(EMPTY_LEAD_FORM);
                        setLeadModalOpen(true);
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Lead
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setActiveTab('discover')}>
                      Discover & Import
                    </Button>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-hidden rounded-[10px] border border-[#E5E5E0] bg-white md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-semibold uppercase tracking-[0.05em] text-[#52525B]">
                      <tr>
                        <th className="w-10 px-3 py-2.5">
                          <input
                            type="checkbox"
                            aria-label="Select all visible leads"
                            checked={
                              filteredLeads.length > 0 &&
                              filteredLeads.every((l) => selectedLeadIds.includes(l.id))
                            }
                            onChange={toggleSelectAllVisible}
                            className="h-4 w-4 rounded border-[#D4D4CE] accent-[#18181B]"
                          />
                        </th>
                        <th className="px-3 py-2.5">Lead / Contact</th>
                        <th className="px-3 py-2.5">Segment & Stage</th>
                        <th className="px-3 py-2.5">Audit Score & Red Flags</th>
                        <th className="px-3 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFEFEA]">
                      {filteredLeads.map((lead) => {
                        const siteUrl = ensureHttpUrl(lead.websiteUrl);
                        const topIssues = lead.auditSummary?.issues?.slice(0, 2) ?? [];
                        return (
                          <tr key={lead.id} className="align-top hover:bg-[#FAFAF8]/70">
                            <td className="px-3 py-3">
                              <input
                                type="checkbox"
                                aria-label={`Select ${lead.companyName}`}
                                checked={selectedLeadIds.includes(lead.id)}
                                onChange={() => toggleLeadSelection(lead.id)}
                                className="mt-1 h-4 w-4 rounded border-[#D4D4CE] accent-[#18181B]"
                              />
                            </td>
                            <td className="min-w-[210px] px-3 py-3">
                              <p className="font-medium text-[#111827]">{lead.companyName}</p>
                              <p className="mt-0.5 text-xs text-[#52525B]">
                                {[lead.contactName, lead.contactTitle].filter(Boolean).join(' · ') || 'No contact name'}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#71717A]">
                                {lead.email ? <span>{lead.email}</span> : null}
                                {lead.city || lead.country ? (
                                  <span>{[lead.city, lead.country].filter(Boolean).join(', ')}</span>
                                ) : null}
                                {siteUrl ? (
                                  <a
                                    href={siteUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 text-[#111827] underline decoration-[#D4D4CE] hover:decoration-[#111827]"
                                  >
                                    Site
                                    <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex flex-col items-start gap-1.5">
                                <Badge tone={segmentTone(lead.segment)}>{segmentLabel(lead.segment)}</Badge>
                                <Badge tone={stageTone(lead.stage)}>{labelize(lead.stage)}</Badge>
                                {lead.lastReplyIntent ? (
                                  <Badge tone={intentTone(lead.lastReplyIntent)}>
                                    Intent: {labelize(lead.lastReplyIntent)}
                                  </Badge>
                                ) : null}
                              </div>
                            </td>
                            <td className="max-w-[280px] px-3 py-3">
                              {lead.auditSummary ? (
                                <button
                                  type="button"
                                  onClick={() => setAuditModalLead(lead)}
                                  className="text-left"
                                >
                                  <Badge tone={scoreTone(lead.auditSummary.score)}>
                                    Score {lead.auditSummary.score}/100
                                  </Badge>
                                  {topIssues.length > 0 ? (
                                    <ul className="mt-1.5 space-y-0.5 text-[11px] text-[#52525B]">
                                      {topIssues.map((issue, idx) => (
                                        <li key={idx} className="truncate">
                                          • {issue}
                                        </li>
                                      ))}
                                    </ul>
                                  ) : (
                                    <p className="mt-1 text-[11px] text-[#059669]">No major red flags</p>
                                  )}
                                </button>
                              ) : (
                                <span className="text-xs text-[#A1A1AA]">Not audited yet</span>
                              )}
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {canManage ? (
                                  <>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => void handleAuditLead(lead)}
                                      disabled={!lead.websiteUrl || auditingLeadId === lead.id}
                                    >
                                      <Globe className={cn('h-3.5 w-3.5', auditingLeadId === lead.id && 'animate-spin')} />
                                      {auditingLeadId === lead.id ? 'Auditing…' : 'Audit Site'}
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => openRunSkillModal(lead)}
                                    >
                                      <Wand2 className="h-3.5 w-3.5" />
                                      Run Skill
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => openReplyModal(lead)}
                                    >
                                      <MessageSquareText className="h-3.5 w-3.5" />
                                      Log Reply
                                    </Button>
                                  </>
                                ) : null}
                                {canManage && canCreateClient && lead.stage !== 'converted' ? (
                                  <Button
                                    size="sm"
                                    onClick={() => openConvertModal(lead)}
                                  >
                                    <UserCheck className="h-3.5 w-3.5" />
                                    Convert
                                  </Button>
                                ) : null}
                                {canManage ? (
                                  <button
                                    type="button"
                                    aria-label={`Delete ${lead.companyName}`}
                                    onClick={() => setDeleteLeadTarget(lead)}
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Stacked Cards */}
              <div className="space-y-3 md:hidden">
                {filteredLeads.map((lead) => {
                  const siteUrl = ensureHttpUrl(lead.websiteUrl);
                  const topIssues = lead.auditSummary?.issues?.slice(0, 2) ?? [];
                  return (
                    <Card key={lead.id} className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select ${lead.companyName}`}
                            checked={selectedLeadIds.includes(lead.id)}
                            onChange={() => toggleLeadSelection(lead.id)}
                            className="mt-1 h-4 w-4 shrink-0 rounded border-[#D4D4CE] accent-[#18181B]"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[#111827]">
                              {lead.companyName}
                            </p>
                            <p className="truncate text-xs text-[#52525B]">
                              {[lead.contactName, lead.contactTitle].filter(Boolean).join(' · ') || 'No contact name'}
                            </p>
                          </div>
                        </div>
                        {lead.auditSummary ? (
                          <button type="button" onClick={() => setAuditModalLead(lead)} className="shrink-0">
                            <Badge tone={scoreTone(lead.auditSummary.score)}>
                              {lead.auditSummary.score}/100
                            </Badge>
                          </button>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone={segmentTone(lead.segment)}>{segmentLabel(lead.segment)}</Badge>
                        <Badge tone={stageTone(lead.stage)}>{labelize(lead.stage)}</Badge>
                        {lead.lastReplyIntent ? (
                          <Badge tone={intentTone(lead.lastReplyIntent)}>
                            {labelize(lead.lastReplyIntent)}
                          </Badge>
                        ) : null}
                      </div>

                      <div className="space-y-0.5 text-xs text-[#71717A]">
                        {lead.email ? <p className="break-all">{lead.email}</p> : null}
                        {lead.city || lead.country ? (
                          <p>{[lead.city, lead.country].filter(Boolean).join(', ')}</p>
                        ) : null}
                        {siteUrl ? (
                          <a
                            href={siteUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#111827] underline decoration-[#D4D4CE]"
                          >
                            {lead.websiteUrl}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>

                      {topIssues.length > 0 ? (
                        <div className="rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] px-3 py-2 text-[11px] text-[#52525B]">
                          <p className="mb-1 font-semibold uppercase tracking-[0.04em] text-[#71717A]">
                            Top Audit Red Flags
                          </p>
                          <ul className="space-y-0.5">
                            {topIssues.map((issue, idx) => (
                              <li key={idx}>• {issue}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {canManage ? (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleAuditLead(lead)}
                            disabled={!lead.websiteUrl || auditingLeadId === lead.id}
                          >
                            <Globe className={cn('h-3.5 w-3.5', auditingLeadId === lead.id && 'animate-spin')} />
                            {auditingLeadId === lead.id ? 'Auditing…' : 'Audit Site'}
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => openRunSkillModal(lead)}>
                            <Wand2 className="h-3.5 w-3.5" />
                            Run Skill
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => openReplyModal(lead)}>
                            <MessageSquareText className="h-3.5 w-3.5" />
                            Log Reply
                          </Button>
                          {canCreateClient && lead.stage !== 'converted' ? (
                            <Button size="sm" onClick={() => openConvertModal(lead)}>
                              <UserCheck className="h-3.5 w-3.5" />
                              Convert
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                              onClick={() => setDeleteLeadTarget(lead)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </Card>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TAB 2: DISCOVER & IMPORT                                           */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'discover' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Card 1: Niche & City Discovery */}
            <Card className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="studio-heading text-base font-semibold text-[#111827]">
                    Niche & City Discovery
                  </h2>
                  <p className="mt-0.5 text-xs text-[#52525B]">
                    Pull fresh local businesses or B2B SaaS leads directly via Google Places / Serper.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Badge tone={config.googlePlacesConfigured ? 'emerald' : 'neutral'}>
                    Places {config.googlePlacesConfigured ? 'On' : 'Off'}
                  </Badge>
                  <Badge tone={config.serperConfigured ? 'emerald' : 'neutral'}>
                    Serper {config.serperConfigured ? 'On' : 'Off'}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label="Niche / Query"
                  placeholder='e.g. "dental clinics" or "B2B SaaS"'
                  value={discoverQuery}
                  onChange={(e) => setDiscoverQuery(e.target.value)}
                />
                <Input
                  label="City / Location"
                  placeholder="e.g. Bengaluru, Austin"
                  value={discoverLocation}
                  onChange={(e) => setDiscoverLocation(e.target.value)}
                />
                <Select
                  label="Default Segment"
                  value={discoverSegment}
                  onChange={(e) => setDiscoverSegment(e.target.value as OutreachSegment)}
                >
                  {SEGMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    label="Campaign"
                    value={discoverCampaignId}
                    onChange={(e) => setDiscoverCampaignId(e.target.value)}
                  >
                    <option value="">None</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    label="Limit"
                    type="number"
                    min={1}
                    max={25}
                    value={discoverLimit}
                    onChange={(e) => setDiscoverLimit(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void handleDiscover()}
                  disabled={!canManage || discovering}
                >
                  <Search className="h-3.5 w-3.5" />
                  {discovering ? 'Searching…' : 'Run Discovery'}
                </Button>
                {!canManage ? (
                  <span className="text-xs text-[#71717A]">Requires `outreach.manage` permission.</span>
                ) : null}
              </div>

              {discoverResult ? (
                <div className="space-y-2 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3 text-xs">
                  {discoverResult.notice ? (
                    <div className="flex items-start gap-2 rounded-[6px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[#92400E]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{discoverResult.notice}</span>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <p className="text-[#71717A]">Raw Found</p>
                      <p className="font-semibold text-[#111827] tabular-nums">{discoverResult.rawFound}</p>
                    </div>
                    <div>
                      <p className="text-[#71717A]">Imported</p>
                      <p className="font-semibold text-[#059669] tabular-nums">
                        {discoverResult.imported.length}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#71717A]">Duplicates</p>
                      <p className="font-semibold text-[#111827] tabular-nums">
                        {discoverResult.skippedDuplicates}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#71717A]">Suppressed</p>
                      <p className="font-semibold text-[#DC2626] tabular-nums">
                        {discoverResult.skippedSuppressed}
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}
            </Card>

            {/* Card 2: Bulk CSV / Paste Import */}
            <Card className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="studio-heading text-base font-semibold text-[#111827]">
                    Bulk CSV / Paste Import
                  </h2>
                  <p className="mt-0.5 text-xs text-[#52525B]">
                    Upload a `.csv` file or paste rows. Automatically deduplicates and skips DNC entries.
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setCsvText(SAMPLE_CSV)}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Load Sample
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  label="Default Segment"
                  value={csvSegment}
                  onChange={(e) => setCsvSegment(e.target.value as OutreachSegment)}
                >
                  {SEGMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Attach to Campaign"
                  value={csvCampaignId}
                  onChange={(e) => setCsvCampaignId(e.target.value)}
                >
                  <option value="">None</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>

              <Textarea
                label="CSV Data"
                rows={6}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder="company_name,contact_name,email,website_url,city,country"
                className="font-mono text-xs"
              />

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={csvFileRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => void handleCsvFileChange(e)}
                  className="hidden"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => csvFileRef.current?.click()}
                  disabled={!canManage}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Upload .csv
                </Button>
                <Button
                  size="sm"
                  onClick={() => void handleImportCsv()}
                  disabled={!canManage || importingCsv}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {importingCsv ? 'Importing…' : 'Import Leads'}
                </Button>
              </div>

              {csvResult ? (
                <div className="grid grid-cols-3 gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] p-3 text-xs">
                  <div>
                    <p className="text-[#065F46]">Imported</p>
                    <p className="font-semibold text-[#065F46] tabular-nums">
                      {csvResult.imported.length}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#065F46]">Skipped Dupes</p>
                    <p className="font-semibold text-[#065F46] tabular-nums">
                      {csvResult.skippedDuplicates}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#065F46]">Skipped DNC</p>
                    <p className="font-semibold text-[#065F46] tabular-nums">
                      {csvResult.skippedSuppressed}
                    </p>
                  </div>
                </div>
              ) : null}
            </Card>
          </div>

          {/* Card 3: Sellbird & MCP Bridge */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="studio-heading text-base font-semibold text-[#111827]">
                  Sellbird & MCP Bridge
                </h2>
                <p className="mt-0.5 text-xs text-[#52525B]">
                  Sync leads to Sellbird or invoke Avunor Ops Outreach tools directly from your MCP client.
                </p>
              </div>
              <Badge tone={config.sellbirdConfigured ? 'emerald' : 'amber'}>
                Sellbird {config.sellbirdConfigured ? 'Connected' : 'Not Configured'}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleExportSellbirdCsv()}
                disabled={exportingCsv}
              >
                <Download className="h-3.5 w-3.5" />
                Export Sellbird CSV
              </Button>
              {canManage ? (
                <Button
                  size="sm"
                  onClick={() => void handlePushSellbird()}
                  disabled={pushingSellbird}
                >
                  <Send className="h-3.5 w-3.5" />
                  {pushingSellbird
                    ? 'Pushing…'
                    : selectedLeadIds.length > 0
                      ? `Push Selected (${selectedLeadIds.length}) to Sellbird`
                      : `Push All Visible (${filteredLeads.length}) to Sellbird`}
                </Button>
              ) : null}
            </div>

            {sellbirdFeedback ? (
              <div
                className={cn(
                  'rounded-[8px] border px-3.5 py-2.5 text-xs',
                  sellbirdFeedback.ok
                    ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                    : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]',
                )}
              >
                {sellbirdFeedback.detail}
              </div>
            ) : null}

            <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[#111827]">
                  <Terminal className="h-3.5 w-3.5 text-[#52525B]" />
                  <span>MCP Endpoint:</span>
                  <code className="rounded border border-[#E5E5E0] bg-white px-1.5 py-0.5 font-mono text-[11px]">
                    {config.mcpUrl}
                  </code>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void copyText(config.mcpUrl, 'mcp-url', 'Copied MCP endpoint.')}
                >
                  {copiedId === 'mcp-url' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === 'mcp-url' ? 'Copied' : 'Copy URL'}
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {MCP_OUTREACH_TOOLS.map((tool) => (
                  <div
                    key={tool.name}
                    className="rounded-[7px] border border-[#E5E5E0] bg-white p-2.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <code className="truncate font-mono text-[11px] font-semibold text-[#111827]">
                        {tool.name}
                      </code>
                      <button
                        type="button"
                        aria-label={`Copy ${tool.name}`}
                        onClick={() => void copyText(tool.name, tool.name, `Copied ${tool.name}.`)}
                        className="shrink-0 text-[#71717A] hover:text-[#111827]"
                      >
                        {copiedId === tool.name ? (
                          <Check className="h-3 w-3 text-[#059669]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-[#52525B]">{tool.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {/* Recent Discovery Runs */}
          <Card className="space-y-3">
            <h2 className="studio-heading text-base font-semibold text-[#111827]">
              Recent Discovery & Import Runs
            </h2>
            {discoveryRuns.length === 0 ? (
              <p className="text-xs text-[#71717A]">No discovery or CSV import runs recorded yet.</p>
            ) : (
              <>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#E5E5E0] text-[11px] uppercase tracking-[0.04em] text-[#52525B]">
                      <tr>
                        <th className="py-2 pr-3">Query / Source</th>
                        <th className="py-2 pr-3">Location</th>
                        <th className="py-2 pr-3">Segment</th>
                        <th className="py-2 pr-3 text-right">Found</th>
                        <th className="py-2 pr-3 text-right">Imported</th>
                        <th className="py-2 text-right">Run At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFEFEA]">
                      {discoveryRuns.map((run) => (
                        <tr key={run.id}>
                          <td className="py-2.5 pr-3">
                            <p className="font-medium text-[#111827]">{run.query}</p>
                            <p className="text-[11px] text-[#71717A]">{labelize(run.source)}</p>
                          </td>
                          <td className="py-2.5 pr-3 text-[#52525B]">{run.location ?? '—'}</td>
                          <td className="py-2.5 pr-3">
                            <Badge tone={segmentTone(run.segment)}>{segmentLabel(run.segment)}</Badge>
                          </td>
                          <td className="py-2.5 pr-3 text-right tabular-nums text-[#52525B]">
                            {run.resultsFound}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-[#059669]">
                            {run.leadsImported}
                          </td>
                          <td className="py-2.5 text-right text-[#71717A]">
                            {formatDateTime(run.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="space-y-2 sm:hidden">
                  {discoveryRuns.map((run) => (
                    <div
                      key={run.id}
                      className="rounded-[7px] border border-[#E5E5E0] bg-[#FAFAF8] p-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-[#111827]">{run.query}</p>
                        <Badge tone={segmentTone(run.segment)}>{segmentLabel(run.segment)}</Badge>
                      </div>
                      <p className="mt-1 text-[11px] text-[#71717A]">
                        {labelize(run.source)} · {run.location ?? 'Any location'} · {formatDate(run.createdAt)}
                      </p>
                      <p className="mt-1 font-medium text-[#111827] tabular-nums">
                        {run.leadsImported} imported of {run.resultsFound} found
                      </p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TAB 3: CAMPAIGNS & EMAIL QUEUE                                     */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'campaigns' ? (
        <div className="space-y-5">
          {/* Campaigns */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="studio-heading text-base font-semibold text-[#111827]">
                  Outreach Campaigns
                </h2>
                <p className="text-xs text-[#52525B]">
                  Control daily caps, sending windows, and manual approval vs auto-send per campaign.
                </p>
              </div>
              {canManage ? (
                <Button size="sm" onClick={openCreateCampaign}>
                  <Plus className="h-3.5 w-3.5" />
                  New Campaign
                </Button>
              ) : null}
            </div>

            {campaigns.length === 0 ? (
              <EmptyState
                title="No campaigns yet"
                description="Create a campaign to group leads, set daily send caps, and schedule email drips."
                action={
                  canManage ? (
                    <Button size="sm" onClick={openCreateCampaign}>
                      <Plus className="h-3.5 w-3.5" />
                      New Campaign
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {campaigns.map((c) => {
                  const busy = busyCampaignId === c.id;
                  return (
                    <Card key={c.id} className="flex flex-col justify-between gap-3">
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="truncate text-sm font-semibold text-[#111827]">{c.name}</h3>
                            <p className="mt-0.5 text-xs text-[#52525B]">
                              Skill: {c.skillName ?? 'Custom / Any'}
                            </p>
                          </div>
                          <Badge tone={campaignStatusTone(c.status)}>{labelize(c.status)}</Badge>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          <Badge tone={segmentTone(c.segment)}>{segmentLabel(c.segment)}</Badge>
                          <Badge tone={c.sendMode === 'auto_send' ? 'amber' : 'blue'}>
                            {c.sendMode === 'auto_send' ? 'Auto-Send' : 'Approval Required'}
                          </Badge>
                        </div>

                        <div className="grid grid-cols-2 gap-2 rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] px-3 py-2 text-xs sm:grid-cols-3">
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.04em] text-[#71717A]">
                              Daily Cap
                            </p>
                            <p className="font-semibold text-[#111827] tabular-nums">
                              {c.dailyLimit}/day
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.04em] text-[#71717A]">
                              Send Window
                            </p>
                            <p className="font-medium text-[#111827] tabular-nums">
                              {String(c.sendWindowStartHour).padStart(2, '0')}:00–
                              {String(c.sendWindowEndHour).padStart(2, '0')}:00
                            </p>
                          </div>
                          <div className="col-span-2 sm:col-span-1">
                            <p className="text-[10px] uppercase tracking-[0.04em] text-[#71717A]">
                              Timezone
                            </p>
                            <p className="truncate font-medium text-[#111827]">{c.timezone}</p>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-3 text-[11px] text-[#52525B] tabular-nums">
                          <span>{c.leadCount ?? 0} leads</span>
                          <span>{c.sentCount ?? 0} sent</span>
                          <span>{c.repliedCount ?? 0} replied</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[#EFEFEA] pt-3">
                        {canManage ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void handleToggleCampaignStatus(c)}
                          >
                            {c.status === 'active' ? (
                              <>
                                <Pause className="h-3.5 w-3.5" />
                                Pause
                              </>
                            ) : (
                              <>
                                <Play className="h-3.5 w-3.5" />
                                Activate
                              </>
                            )}
                          </Button>
                        ) : null}
                        {canSend ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void handleToggleSendMode(c)}
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {c.sendMode === 'auto_send' ? 'Require Approval' : 'Enable Auto-Send'}
                          </Button>
                        ) : null}
                        {canManage ? (
                          <div className="ml-auto flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Edit ${c.name}`}
                              onClick={() => openEditCampaign(c)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${c.name}`}
                              disabled={busy}
                              onClick={() => void handleDeleteCampaign(c)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>

          {/* Email Approval & Drip Queue */}
          <Card className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="studio-heading text-base font-semibold text-[#111827]">
                  Email Approval & Drip Queue
                </h2>
                <p className="text-xs text-[#52525B]">
                  Review AI-drafted emails before they enter the scheduled drip queue.
                </p>
              </div>
              {canSend ? (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#52525B]">
                    <input
                      type="checkbox"
                      checked={ignoreWindow}
                      onChange={(e) => setIgnoreWindow(e.target.checked)}
                      className="h-4 w-4 rounded border-[#D4D4CE] accent-[#18181B]"
                    />
                    Ignore window
                  </label>
                  <Button
                    size="sm"
                    onClick={() => void handleRunDrip()}
                    disabled={runningDrip}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {runningDrip ? 'Sending…' : 'Send Due Now'}
                  </Button>
                </div>
              ) : null}
            </div>

            {dripResult ? (
              <div className="space-y-2 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-xs text-[#1E40AF]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">
                    Drip Run: {dripResult.sent} sent · {dripResult.scanned} scanned ·{' '}
                    {dripResult.failed} failed
                  </p>
                  <button
                    type="button"
                    onClick={() => setDripResult(null)}
                    className="text-[#1E40AF]/80 hover:text-[#1E40AF]"
                    aria-label="Close drip result"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-[11px]">
                  Skipped — Suppressed: {dripResult.skippedSuppressed} · Replied:{' '}
                  {dripResult.skippedReplied} · Daily Cap: {dripResult.skippedCap} · Window:{' '}
                  {dripResult.skippedWindow}
                </p>
                {dripResult.details.length > 0 ? (
                  <ul className="max-h-28 space-y-0.5 overflow-y-auto border-t border-[#BFDBFE] pt-1.5 text-[11px]">
                    {dripResult.details.map((line, i) => (
                      <li key={i}>• {line}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <div className="inline-flex gap-1.5">
                {(
                  [
                    { value: 'pending', label: 'Draft / Pending' },
                    { value: 'approved', label: 'Approved' },
                    { value: 'scheduled', label: 'Scheduled' },
                    { value: 'sent', label: 'Sent' },
                    { value: 'failed', label: 'Failed' },
                    { value: 'all', label: 'All' },
                  ] as ReadonlyArray<{ value: EmailQueueFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setEmailQueueFilter(f.value)}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                      emailQueueFilter === f.value
                        ? 'border-[#18181B] bg-[#18181B] text-white'
                        : 'border-[#E5E5E0] bg-[#FAFAF8] text-[#52525B] hover:bg-[#F4F4F1]',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredEmailMessages.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#71717A]">
                No emails in this queue view. Run an Outreach Skill on a lead to generate drafts.
              </p>
            ) : (
              <div className="space-y-3">
                {filteredEmailMessages.map((msg) => {
                  const busy = busyMessageId === msg.id;
                  const canApprove = canSend && (msg.status === 'draft' || msg.status === 'failed');
                  return (
                    <div
                      key={msg.id}
                      className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Mail className="h-3.5 w-3.5 shrink-0 text-[#52525B]" />
                            <p className="text-sm font-semibold text-[#111827]">
                              {msg.subject || '(No subject)'}
                            </p>
                          </div>
                          <p className="mt-0.5 text-xs text-[#52525B]">
                            To: {msg.leadCompanyName ?? 'Lead'}
                            {msg.leadEmail ? ` <${msg.leadEmail}>` : ''} · Step {msg.stepNumber}
                            {msg.campaignName ? ` · ${msg.campaignName}` : ''}
                          </p>
                        </div>
                        <Badge tone={messageStatusTone(msg.status)}>{labelize(msg.status)}</Badge>
                      </div>

                      <p className="mt-2 whitespace-pre-wrap rounded-[6px] border border-[#EFEFEA] bg-white px-3 py-2 text-xs text-[#27272A]">
                        {msg.bodyText}
                      </p>

                      {msg.errorMessage ? (
                        <p className="mt-2 text-xs text-[#DC2626]">Error: {msg.errorMessage}</p>
                      ) : null}

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <p className="flex items-center gap-1 text-[11px] text-[#71717A]">
                          <Clock className="h-3 w-3" />
                          {msg.sentAt
                            ? `Sent ${formatDateTime(msg.sentAt)}`
                            : msg.scheduledFor
                              ? `Scheduled ${formatDateTime(msg.scheduledFor)}`
                              : `Created ${formatDateTime(msg.createdAt)}`}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canManage && msg.status !== 'sent' ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => openEditMessage(msg)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </Button>
                          ) : null}
                          {canApprove ? (
                            <Button
                              variant="success"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleApproveMessage(msg)}
                            >
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </Button>
                          ) : null}
                          {canManage && msg.status !== 'sent' ? (
                            <button
                              type="button"
                              aria-label="Delete message"
                              disabled={busy}
                              onClick={() => void handleDeleteMessage(msg)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TAB 4: DM & WHATSAPP SCRIPTS                                       */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'dms' ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <strong>Account Safety Mode:</strong> Instagram DMs, LinkedIn messages, and WhatsApp
              scripts are AI-tailored for <strong>manual send</strong> only. Copy the script, open
              the prospect’s profile, send personally, then mark it sent here so your accounts stay
              safe from platform bans.
            </p>
          </div>

          <div className="-mx-3.5 overflow-x-auto px-3.5 sm:mx-0 sm:px-0">
            <div className="inline-flex gap-1.5">
              {(
                [
                  { value: 'all', label: 'All Channels' },
                  { value: 'instagram_dm', label: 'Instagram DM' },
                  { value: 'linkedin_dm', label: 'LinkedIn DM' },
                  { value: 'whatsapp_script', label: 'WhatsApp Opt-in' },
                ] as ReadonlyArray<{ value: DmChannelFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setDmChannelFilter(f.value)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                    dmChannelFilter === f.value
                      ? 'border-[#18181B] bg-[#18181B] text-white'
                      : 'border-[#E5E5E0] bg-white text-[#52525B] hover:bg-[#F4F4F1]',
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {dmMessages.length === 0 ? (
            <EmptyState
              title="No DM or WhatsApp scripts yet"
              description="Run a multi-channel or social Outreach Skill on any lead to generate personalized DM scripts."
              action={
                <Button variant="secondary" size="sm" onClick={() => setActiveTab('leads')}>
                  Go to Leads Pipeline
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {dmMessages.map((msg) => {
                const lead = leadById.get(msg.leadId);
                const profileUrl = buildProfileUrl(msg.channel, lead);
                const busy = busyMessageId === msg.id;
                return (
                  <Card key={msg.id} className="flex flex-col justify-between gap-3">
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <MessageCircle className="h-3.5 w-3.5 shrink-0 text-[#52525B]" />
                            <p className="truncate text-sm font-semibold text-[#111827]">
                              {msg.leadCompanyName ?? lead?.companyName ?? 'Lead'}
                            </p>
                          </div>
                          <p className="mt-0.5 text-xs text-[#52525B]">
                            {channelLabel(msg.channel)} · Step {msg.stepNumber}
                            {lead?.contactName ? ` · ${lead.contactName}` : ''}
                          </p>
                        </div>
                        <Badge tone={messageStatusTone(msg.status)}>{labelize(msg.status)}</Badge>
                      </div>

                      <p className="whitespace-pre-wrap rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] p-3 text-xs leading-relaxed text-[#27272A]">
                        {msg.bodyText}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-[#EFEFEA] pt-3">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          void copyText(msg.bodyText, msg.id, 'Copied script to clipboard.')
                        }
                      >
                        {copiedId === msg.id ? (
                          <Check className="h-3.5 w-3.5 text-[#059669]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedId === msg.id ? 'Copied' : 'Copy Script'}
                      </Button>

                      {profileUrl ? (
                        <a
                          href={profileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-9 items-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-white px-2.5 text-xs font-medium text-[#111827] hover:bg-[#F7F7F5] sm:h-8"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open Profile
                        </a>
                      ) : null}

                      {canManage && msg.status !== 'sent' ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEditMessage(msg)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            disabled={busy}
                            className="ml-auto"
                            onClick={() => void handleMarkMessageSent(msg)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Mark Sent
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TAB 5: OUTREACH SKILLS                                             */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'skills' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="studio-heading text-base font-semibold text-[#111827]">
                Outreach Skills Library
              </h2>
              <p className="text-xs text-[#52525B]">
                Reusable Markdown playbooks and multi-step sequences tailored per segment.
              </p>
            </div>
            {canManageSkills ? (
              <Button size="sm" onClick={openCreateSkill}>
                <Plus className="h-3.5 w-3.5" />
                New Skill
              </Button>
            ) : null}
          </div>

          {skills.length === 0 ? (
            <EmptyState
              title="No outreach skills found"
              description="Create your first reusable Outreach Skill with custom prompts and sequence steps."
              action={
                canManageSkills ? (
                  <Button size="sm" onClick={openCreateSkill}>
                    <Plus className="h-3.5 w-3.5" />
                    New Skill
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {skills.map((skill) => (
                <Card key={skill.id} className="flex flex-col justify-between gap-3">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-[#111827]">{skill.name}</h3>
                        {skill.description ? (
                          <p className="mt-0.5 text-xs text-[#52525B]">{skill.description}</p>
                        ) : null}
                      </div>
                      {skill.isSystem ? <Badge tone="neutral">System</Badge> : null}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Badge tone={segmentTone(skill.segment)}>{segmentLabel(skill.segment)}</Badge>
                      <Badge tone="blue">{channelLabel(skill.channel)}</Badge>
                      <Badge tone="violet">
                        <Layers className="h-3 w-3" />
                        {skill.sequenceSteps.length} step{skill.sequenceSteps.length === 1 ? '' : 's'}
                      </Badge>
                    </div>

                    <p className="line-clamp-3 rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] px-3 py-2 font-mono text-[11px] text-[#3F3F46]">
                      {skill.systemPrompt}
                    </p>

                    {skill.sequenceSteps.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {skill.sequenceSteps.map((st, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 rounded border border-[#E5E5E0] bg-white px-2 py-0.5 text-[10px] font-medium text-[#52525B]"
                          >
                            Day {st.dayOffset} · {channelLabel(st.channel)}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {canManageSkills ? (
                    <div className="flex items-center justify-end gap-2 border-t border-[#EFEFEA] pt-3">
                      <Button variant="secondary" size="sm" onClick={() => openEditSkill(skill)}>
                        <Pencil className="h-3.5 w-3.5" />
                        Edit Skill
                      </Button>
                      {!skill.isSystem ? (
                        <button
                          type="button"
                          aria-label={`Delete ${skill.name}`}
                          onClick={() => void handleDeleteSkill(skill)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TAB 6: DELIVERABILITY & DNC                                        */}
      {/* ------------------------------------------------------------------ */}
      {activeTab === 'deliverability' ? (
        <div className="space-y-4">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="studio-heading text-base font-semibold text-[#111827]">
                  Sender & Deliverability Configuration
                </h2>
                <p className="mt-0.5 text-xs text-[#52525B]">
                  Protect your primary studio domain reputation for client invoices and contracts.
                </p>
              </div>
              <Badge tone={config.resendConfigured ? 'emerald' : 'crimson'}>
                Resend {config.resendConfigured ? 'Configured' : 'Missing Key'}
              </Badge>
            </div>

            {!config.usingSecondaryDomain ? (
              <div className="flex items-start gap-2.5 rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 text-xs text-[#92400E]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">Recommended: Use a dedicated secondary sending domain</p>
                  <p className="mt-0.5">
                    Currently falling back to <code>{config.fallbackFromEmail}</code>. Set{' '}
                    <code>OUTREACH_FROM_EMAIL</code> to a warmed secondary domain (for example{' '}
                    <code>hello@avunorlabs.com</code>) so cold outreach never affects client invoice
                    deliverability.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-xs text-[#065F46]">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Sending from dedicated secondary domain address{' '}
                  <code>{config.outreachFromEmail}</code>. Primary studio domain is isolated.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
                <p className="text-[11px] uppercase tracking-[0.04em] text-[#71717A]">
                  OUTREACH_FROM_EMAIL
                </p>
                <p className="mt-1 break-all font-mono text-xs font-medium text-[#111827]">
                  {config.outreachFromEmail ?? 'Not set (using fallback)'}
                </p>
              </div>
              <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
                <p className="text-[11px] uppercase tracking-[0.04em] text-[#71717A]">
                  EMAIL_FROM (Invoices Fallback)
                </p>
                <p className="mt-1 break-all font-mono text-xs font-medium text-[#111827]">
                  {config.fallbackFromEmail}
                </p>
              </div>
              <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
                <p className="text-[11px] uppercase tracking-[0.04em] text-[#71717A]">
                  Connected Providers
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Badge tone={config.googlePlacesConfigured ? 'emerald' : 'neutral'}>Places</Badge>
                  <Badge tone={config.serperConfigured ? 'emerald' : 'neutral'}>Serper</Badge>
                  <Badge tone={config.sellbirdConfigured ? 'emerald' : 'neutral'}>Sellbird</Badge>
                </div>
              </div>
            </div>
          </Card>

          <Card className="space-y-4">
            <div>
              <h2 className="studio-heading text-base font-semibold text-[#111827]">
                Global Do-Not-Contact & Unsubscribe List
              </h2>
              <p className="mt-0.5 text-xs text-[#52525B]">
                Any email or domain listed here is automatically blocked during imports, generation, and drip sending.
              </p>
            </div>

            {canSend ? (
              <div className="grid grid-cols-1 gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5 sm:grid-cols-2 lg:grid-cols-5">
                <Input
                  label="Email"
                  type="email"
                  placeholder="person@domain.com"
                  value={suppEmail}
                  onChange={(e) => setSuppEmail(e.target.value)}
                />
                <Input
                  label="Domain"
                  placeholder="domain.com"
                  value={suppDomain}
                  onChange={(e) => setSuppDomain(e.target.value)}
                />
                <Select
                  label="Reason"
                  value={suppReason}
                  onChange={(e) => setSuppReason(e.target.value)}
                >
                  <option value="manual_dnc">Manual DNC</option>
                  <option value="unsubscribed">Unsubscribed</option>
                  <option value="bounced">Bounced</option>
                </Select>
                <Input
                  label="Notes"
                  placeholder="Optional reason note"
                  value={suppNotes}
                  onChange={(e) => setSuppNotes(e.target.value)}
                />
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    size="md"
                    disabled={suppSaving}
                    onClick={() => void handleAddSuppression()}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {suppSaving ? 'Adding…' : 'Add Entry'}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#71717A]">
                Read-only view. Adding or removing suppression entries requires `outreach.send`.
              </p>
            )}

            {suppressions.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#71717A]">
                Suppression list is currently empty.
              </p>
            ) : (
              <>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#E5E5E0] text-[11px] uppercase tracking-[0.04em] text-[#52525B]">
                      <tr>
                        <th className="py-2 pr-3">Email / Domain</th>
                        <th className="py-2 pr-3">Reason</th>
                        <th className="py-2 pr-3">Notes</th>
                        <th className="py-2 pr-3">Added</th>
                        <th className="py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFEFEA]">
                      {suppressions.map((entry) => (
                        <tr key={entry.id}>
                          <td className="py-2.5 pr-3 font-mono text-[#111827]">
                            {entry.email || entry.domain || '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <Badge tone={entry.reason === 'bounced' ? 'crimson' : 'amber'}>
                              {labelize(entry.reason)}
                            </Badge>
                          </td>
                          <td className="py-2.5 pr-3 text-[#52525B]">{entry.notes ?? '—'}</td>
                          <td className="py-2.5 pr-3 text-[#71717A]">{formatDate(entry.createdAt)}</td>
                          <td className="py-2.5 text-right">
                            {canSend ? (
                              <button
                                type="button"
                                aria-label="Remove suppression"
                                onClick={() => void handleDeleteSuppression(entry)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="space-y-2 sm:hidden">
                  {suppressions.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-2 rounded-[7px] border border-[#E5E5E0] bg-[#FAFAF8] p-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="break-all font-mono font-medium text-[#111827]">
                          {entry.email || entry.domain || '—'}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={entry.reason === 'bounced' ? 'crimson' : 'amber'}>
                            {labelize(entry.reason)}
                          </Badge>
                          <span className="text-[11px] text-[#71717A]">
                            {formatDate(entry.createdAt)}
                          </span>
                        </div>
                        {entry.notes ? <p className="text-[11px] text-[#52525B]">{entry.notes}</p> : null}
                      </div>
                      {canSend ? (
                        <button
                          type="button"
                          aria-label="Remove suppression"
                          onClick={() => void handleDeleteSuppression(entry)}
                          className="shrink-0 p-1.5 text-[#71717A] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>
      ) : null}

      {/* ================================================================== */}
      {/* MODALS                                                             */}
      {/* ================================================================== */}

      {/* Add Lead Modal */}
      <Modal
        open={leadModalOpen}
        onClose={() => setLeadModalOpen(false)}
        title="Add Outreach Lead"
        description="Manually add a prospect company or founder to your outreach pipeline."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setLeadModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleCreateLead()} disabled={leadSaving}>
              {leadSaving ? 'Saving…' : 'Save Lead'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Company Name"
            required
            value={leadForm.companyName}
            onChange={(e) => setLeadForm((p) => ({ ...p, companyName: e.target.value }))}
          />
          <Select
            label="Segment"
            value={leadForm.segment}
            onChange={(e) => setLeadForm((p) => ({ ...p, segment: e.target.value as OutreachSegment }))}
          >
            {SEGMENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Input
            label="Contact Name"
            value={leadForm.contactName}
            onChange={(e) => setLeadForm((p) => ({ ...p, contactName: e.target.value }))}
          />
          <Input
            label="Contact Title"
            placeholder="Founder, CEO, Marketing Head"
            value={leadForm.contactTitle}
            onChange={(e) => setLeadForm((p) => ({ ...p, contactTitle: e.target.value }))}
          />
          <Input
            label="Email"
            type="email"
            value={leadForm.email}
            onChange={(e) => setLeadForm((p) => ({ ...p, email: e.target.value }))}
          />
          <Input
            label="Phone / WhatsApp"
            value={leadForm.phone}
            onChange={(e) => setLeadForm((p) => ({ ...p, phone: e.target.value }))}
          />
          <Input
            label="Website URL"
            placeholder="https://example.com"
            value={leadForm.websiteUrl}
            onChange={(e) => setLeadForm((p) => ({ ...p, websiteUrl: e.target.value }))}
          />
          <Select
            label="Campaign"
            value={leadForm.campaignId}
            onChange={(e) => setLeadForm((p) => ({ ...p, campaignId: e.target.value }))}
          >
            <option value="">Unassigned</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Input
            label="Instagram Handle"
            placeholder="@handle"
            value={leadForm.instagramHandle}
            onChange={(e) => setLeadForm((p) => ({ ...p, instagramHandle: e.target.value }))}
          />
          <Input
            label="LinkedIn URL"
            placeholder="https://linkedin.com/in/..."
            value={leadForm.linkedinUrl}
            onChange={(e) => setLeadForm((p) => ({ ...p, linkedinUrl: e.target.value }))}
          />
          <Input
            label="City"
            value={leadForm.city}
            onChange={(e) => setLeadForm((p) => ({ ...p, city: e.target.value }))}
          />
          <Input
            label="Country"
            value={leadForm.country}
            onChange={(e) => setLeadForm((p) => ({ ...p, country: e.target.value }))}
          />
          <div className="sm:col-span-2">
            <Textarea
              label="Notes"
              rows={2}
              value={leadForm.notes}
              onChange={(e) => setLeadForm((p) => ({ ...p, notes: e.target.value }))}
            />
          </div>
        </div>
      </Modal>

      {/* Website Audit Modal */}
      <Modal
        open={Boolean(auditModalLead)}
        onClose={() => setAuditModalLead(null)}
        title={`Website Audit · ${auditModalLead?.companyName ?? ''}`}
        description={auditData?.url ?? ''}
        maxWidth="max-w-xl"
        footer={
          <>
            {auditModalLead && canManage ? (
              <Button
                variant="secondary"
                onClick={() => {
                  const target = auditModalLead;
                  setAuditModalLead(null);
                  openRunSkillModal(target);
                }}
              >
                <Wand2 className="h-3.5 w-3.5" />
                Run Skill Using Audit
              </Button>
            ) : null}
            <Button onClick={() => setAuditModalLead(null)}>Done</Button>
          </>
        }
      >
        {auditData ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
              <div>
                <p className="font-semibold text-[#111827]">{auditData.title || 'Untitled page'}</p>
                <p className="mt-0.5 text-[#71717A]">
                  Status {auditData.httpStatus ?? '—'} ·{' '}
                  {auditData.loadTimeMs != null ? `${auditData.loadTimeMs}ms` : 'Load time n/a'} ·
                  Audited {formatDateTime(auditData.auditedAt)}
                </p>
              </div>
              <Badge tone={scoreTone(auditData.score)}>Score {auditData.score}/100</Badge>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <Badge tone={auditData.hasSsl ? 'emerald' : 'crimson'}>
                SSL {auditData.hasSsl ? 'OK' : 'Missing'}
              </Badge>
              <Badge tone={auditData.hasViewport ? 'emerald' : 'crimson'}>
                Mobile {auditData.hasViewport ? 'OK' : 'Missing'}
              </Badge>
              <Badge tone={auditData.hasMetaDescription ? 'emerald' : 'amber'}>
                Meta {auditData.hasMetaDescription ? 'OK' : 'Missing'}
              </Badge>
              <Badge tone={auditData.hasOgTags ? 'emerald' : 'neutral'}>
                OG {auditData.hasOgTags ? 'OK' : 'Missing'}
              </Badge>
              <Badge tone={auditData.hasClearCta ? 'emerald' : 'amber'}>
                CTA {auditData.hasClearCta ? 'Found' : 'Weak'}
              </Badge>
              <Badge tone={auditData.hasSchemaMarkup ? 'emerald' : 'neutral'}>
                Schema {auditData.hasSchemaMarkup ? 'Yes' : 'No'}
              </Badge>
              <Badge tone={auditData.hasBookingOrForm ? 'emerald' : 'amber'}>
                Form/Booking {auditData.hasBookingOrForm ? 'Yes' : 'No'}
              </Badge>
            </div>

            {auditData.pitchAngle ? (
              <div className="rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[#1E40AF]">
                <p className="font-semibold">Suggested Pitch Angle</p>
                <p className="mt-1">{auditData.pitchAngle}</p>
              </div>
            ) : null}

            <div>
              <p className="mb-1.5 font-semibold text-[#111827]">Issues / Red Flags</p>
              {auditData.issues.length > 0 ? (
                <ul className="space-y-1 rounded-[7px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[#991B1B]">
                  {auditData.issues.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[#059669]">No critical issues flagged.</p>
              )}
            </div>

            {auditData.opportunities.length > 0 ? (
              <div>
                <p className="mb-1.5 font-semibold text-[#111827]">Opportunities</p>
                <ul className="space-y-1 rounded-[7px] border border-[#A7F3D0] bg-[#ECFDF5] p-3 text-[#065F46]">
                  {auditData.opportunities.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {auditData.techHints.length > 0 ? (
              <div>
                <p className="mb-1.5 font-semibold text-[#111827]">Detected Tech Hints</p>
                <div className="flex flex-wrap gap-1.5">
                  {auditData.techHints.map((hint, i) => (
                    <Badge key={i} tone="neutral">
                      {hint}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-[#52525B]">No audit data available.</p>
        )}
      </Modal>

      {/* Run Skill Modal */}
      <Modal
        open={Boolean(runSkillLead)}
        onClose={() => setRunSkillLead(null)}
        title={`Run Outreach Skill · ${runSkillLead?.companyName ?? ''}`}
        description="Generates tailored email sequences and social DM scripts using Gemini, ChatGPT, or template fallback."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRunSkillLead(null)}>
              Cancel
            </Button>
            <Button onClick={() => void handleGenerateSequence()} disabled={generatingSeq || !runSkillId}>
              <Sparkles className="h-3.5 w-3.5" />
              {generatingSeq ? 'Generating…' : 'Generate Sequence'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Outreach Skill"
            value={runSkillId}
            onChange={(e) => setRunSkillId(e.target.value)}
          >
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({segmentLabel(s.segment)} · {s.sequenceSteps.length} steps)
              </option>
            ))}
          </Select>
          <Select
            label="Attach to Campaign (Optional)"
            value={runSkillCampaignId}
            onChange={(e) => setRunSkillCampaignId(e.target.value)}
          >
            <option value="">No campaign</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({labelize(c.sendMode)})
              </option>
            ))}
          </Select>
          <p className="rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] px-3 py-2 text-xs text-[#52525B]">
            Generated email drafts appear in <strong>Campaigns & Email Queue</strong>; Instagram,
            LinkedIn, and WhatsApp scripts appear in <strong>DM & WhatsApp Scripts</strong>.
          </p>
        </div>
      </Modal>

      {/* Log Reply & AI Closer Modal */}
      <Modal
        open={Boolean(replyLead)}
        onClose={() => setReplyLead(null)}
        title={`Log Prospect Reply · ${replyLead?.companyName ?? ''}`}
        description="Automatically cancels pending follow-ups and classifies intent for a fast quote close."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReplyLead(null)}>
              Close
            </Button>
            {replyLead && canCreateClient && replyLead.stage !== 'converted' ? (
              <Button
                variant="success"
                onClick={() => openConvertModal(replyLead, replyAnalysis)}
              >
                <UserCheck className="h-3.5 w-3.5" />
                Convert to Client + Draft Quote
              </Button>
            ) : null}
            <Button onClick={() => void handleLogReply()} disabled={replySaving || !replyText.trim()}>
              <Sparkles className="h-3.5 w-3.5" />
              {replySaving ? 'Analyzing…' : 'Save & Analyze Reply'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Textarea
            label="Prospect Reply"
            rows={4}
            placeholder="Paste the email or DM reply here…"
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
          />
          <label className="inline-flex items-center gap-2 text-xs text-[#3F3F46]">
            <input
              type="checkbox"
              checked={replyRunAi}
              onChange={(e) => setReplyRunAi(e.target.checked)}
              className="h-4 w-4 rounded border-[#D4D4CE] accent-[#18181B]"
            />
            Run AI Reply Classifier & Quote Closer
          </label>

          {replyCancelledCount !== null ? (
            <div className="rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] px-3 py-2 text-xs text-[#52525B]">
              Cancelled <strong>{replyCancelledCount}</strong> pending follow-up message
              {replyCancelledCount === 1 ? '' : 's'}.
            </div>
          ) : null}

          {replyAnalysis ? (
            <div className="space-y-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone={intentTone(replyAnalysis.intent)}>
                    Intent: {labelize(replyAnalysis.intent)}
                  </Badge>
                  <Badge tone="neutral">{labelize(replyAnalysis.usedProvider)}</Badge>
                </div>
              </div>
              <p className="text-[#27272A]">{replyAnalysis.summary}</p>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-[#111827]">Suggested Reply</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void copyText(replyAnalysis.suggestedReply, 'suggested-reply', 'Copied suggested reply.')
                    }
                  >
                    {copiedId === 'suggested-reply' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copy
                  </Button>
                </div>
                <p className="whitespace-pre-wrap rounded-[6px] border border-[#EFEFEA] bg-white p-2.5 text-[#27272A]">
                  {replyAnalysis.suggestedReply}
                </p>
              </div>
              {replyAnalysis.suggestedQuoteItems.length > 0 ? (
                <div>
                  <p className="mb-1 font-semibold text-[#111827]">
                    Suggested Quote: {replyAnalysis.suggestedQuoteTitle}
                  </p>
                  <ul className="space-y-1 rounded-[6px] border border-[#EFEFEA] bg-white p-2.5">
                    {replyAnalysis.suggestedQuoteItems.map((it, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-2">
                        <span className="text-[#27272A]">{it.description}</span>
                        <span className="shrink-0 font-semibold text-[#111827] tabular-nums">
                          {it.currency === 'INR' ? '₹' : '$'}
                          {it.amountMajor.toLocaleString('en-IN')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Convert to Client Modal */}
      <Modal
        open={Boolean(convertLead)}
        onClose={() => setConvertLead(null)}
        title={`Convert to Client · ${convertLead?.companyName ?? ''}`}
        description="Creates a studio client record and optionally drafts a proposal quote."
        maxWidth="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConvertLead(null)}>
              Cancel
            </Button>
            <Button onClick={() => void handleConvertLead()} disabled={converting}>
              <UserCheck className="h-3.5 w-3.5" />
              {converting ? 'Converting…' : 'Confirm Conversion'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <label className="flex items-center gap-2 text-sm font-medium text-[#111827]">
            <input
              type="checkbox"
              checked={createDraftQuote}
              onChange={(e) => setCreateDraftQuote(e.target.checked)}
              className="h-4 w-4 rounded border-[#D4D4CE] accent-[#18181B]"
            />
            Also create a Draft Quote
          </label>
          {createDraftQuote ? (
            <div className="space-y-3">
              <Input
                label="Quote Title"
                value={quoteTitle}
                onChange={(e) => setQuoteTitle(e.target.value)}
              />
              <div className="space-y-2">
                <p className="text-xs font-medium text-[#27272A]">Line Items</p>
                {quoteItems.map((item, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 rounded-[7px] border border-[#EFEFEA] bg-[#FAFAF8] p-2.5 sm:grid-cols-[1fr_110px_80px]">
                    <input
                      type="text"
                      placeholder="Description"
                      value={item.description}
                      onChange={(e) =>
                        setQuoteItems((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)),
                        )
                      }
                      className="h-9 rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-base sm:text-xs"
                    />
                    <input
                      type="number"
                      placeholder="Amount"
                      value={item.amountMajor}
                      onChange={(e) =>
                        setQuoteItems((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, amountMajor: e.target.value } : x)),
                        )
                      }
                      className="h-9 rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-base tabular-nums sm:text-xs"
                    />
                    <select
                      value={item.currency}
                      onChange={(e) =>
                        setQuoteItems((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, currency: e.target.value as 'INR' | 'USD' } : x,
                          ),
                        )
                      }
                      className="h-9 rounded-[6px] border border-[#D4D4CE] bg-white px-2 text-base sm:text-xs"
                    >
                      <option value="INR">INR</option>
                      <option value="USD">USD</option>
                    </select>
                  </div>
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setQuoteItems((prev) => [
                      ...prev,
                      {
                        description: '',
                        amountMajor: '',
                        currency: convertLead?.segment === 'local_business' ? 'INR' : 'USD',
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Line Item
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Delete Lead Confirm Modal */}
      <Modal
        open={Boolean(deleteLeadTarget)}
        onClose={() => setDeleteLeadTarget(null)}
        title="Delete Lead"
        description="This permanently removes the lead and its queued outreach messages."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteLeadTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void handleDeleteLead()} disabled={deletingLead}>
              {deletingLead ? 'Deleting…' : 'Delete Lead'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#3F3F46]">
          Delete <strong>{deleteLeadTarget?.companyName}</strong>?
        </p>
      </Modal>

      {/* Campaign Create/Edit Modal */}
      <Modal
        open={campaignModalOpen}
        onClose={() => setCampaignModalOpen(false)}
        title={editingCampaign ? 'Edit Campaign' : 'New Outreach Campaign'}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCampaignModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleSaveCampaign()} disabled={campaignSaving}>
              {campaignSaving ? 'Saving…' : editingCampaign ? 'Save Changes' : 'Create Campaign'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Input
              label="Campaign Name"
              required
              placeholder="e.g. Bengaluru Dental Clinics Q2"
              value={campaignForm.name}
              onChange={(e) => setCampaignForm((p) => ({ ...p, name: e.target.value }))}
            />
          </div>
          <Select
            label="Segment"
            value={campaignForm.segment}
            onChange={(e) => setCampaignForm((p) => ({ ...p, segment: e.target.value as OutreachSegment }))}
          >
            {SEGMENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Select
            label="Default Skill"
            value={campaignForm.skillId}
            onChange={(e) => setCampaignForm((p) => ({ ...p, skillId: e.target.value }))}
          >
            <option value="">None</option>
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select
            label="Send Mode"
            value={campaignForm.sendMode}
            disabled={!canSend}
            onChange={(e) => setCampaignForm((p) => ({ ...p, sendMode: e.target.value as OutreachSendMode }))}
          >
            <option value="approval_required">Approval Required</option>
            {canSend || editingCampaign?.sendMode === 'auto_send' ? (
              <option value="auto_send">Auto-Send</option>
            ) : null}
          </Select>
          <Input
            label="Daily Email Cap"
            type="number"
            min={1}
            max={100}
            value={campaignForm.dailyLimit}
            onChange={(e) => setCampaignForm((p) => ({ ...p, dailyLimit: e.target.value }))}
          />
          <Input
            label="From Name"
            value={campaignForm.fromName}
            onChange={(e) => setCampaignForm((p) => ({ ...p, fromName: e.target.value }))}
          />
          <Input
            label="From Email"
            type="email"
            placeholder={config.outreachFromEmail ?? config.fallbackFromEmail}
            value={campaignForm.fromEmail}
            onChange={(e) => setCampaignForm((p) => ({ ...p, fromEmail: e.target.value }))}
          />
          <Input
            label="Reply-To Email"
            type="email"
            value={campaignForm.replyToEmail}
            onChange={(e) => setCampaignForm((p) => ({ ...p, replyToEmail: e.target.value }))}
          />
          <Input
            label="Timezone"
            value={campaignForm.timezone}
            onChange={(e) => setCampaignForm((p) => ({ ...p, timezone: e.target.value }))}
          />
          <Input
            label="Send Window Start Hour (0-23)"
            type="number"
            min={0}
            max={23}
            value={campaignForm.sendWindowStartHour}
            onChange={(e) => setCampaignForm((p) => ({ ...p, sendWindowStartHour: e.target.value }))}
          />
          <Input
            label="Send Window End Hour (0-23)"
            type="number"
            min={0}
            max={23}
            value={campaignForm.sendWindowEndHour}
            onChange={(e) => setCampaignForm((p) => ({ ...p, sendWindowEndHour: e.target.value }))}
          />
        </div>
      </Modal>

      {/* Edit Message Modal */}
      <Modal
        open={Boolean(editingMessage)}
        onClose={() => setEditingMessage(null)}
        title={`Edit ${editingMessage ? channelLabel(editingMessage.channel) : 'Message'}`}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditingMessage(null)}>
              Cancel
            </Button>
            <Button onClick={() => void handleSaveMessage()} disabled={msgSaving}>
              {msgSaving ? 'Saving…' : 'Save Draft'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {editingMessage?.channel === 'email' ? (
            <Input
              label="Subject Line"
              value={editMsgSubject}
              onChange={(e) => setEditMsgSubject(e.target.value)}
            />
          ) : null}
          <Textarea
            label="Message Body"
            rows={8}
            value={editMsgBody}
            onChange={(e) => setEditMsgBody(e.target.value)}
          />
        </div>
      </Modal>

      {/* Skill Create/Edit Modal */}
      <Modal
        open={skillModalOpen}
        onClose={() => setSkillModalOpen(false)}
        title={editingSkill ? `Edit Skill · ${editingSkill.name}` : 'New Outreach Skill'}
        description="Define the Markdown system prompt, portfolio proof links, and multi-step cadence."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSkillModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleSaveSkill()} disabled={skillSaving}>
              {skillSaving ? 'Saving…' : editingSkill ? 'Save Skill' : 'Create Skill'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Skill Name"
              required
              value={skillForm.name}
              onChange={(e) => setSkillForm((p) => ({ ...p, name: e.target.value }))}
            />
            <div className="grid grid-cols-2 gap-2">
              <Select
                label="Segment"
                value={skillForm.segment}
                onChange={(e) => setSkillForm((p) => ({ ...p, segment: e.target.value as OutreachSegment }))}
              >
                {SEGMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Channel"
                value={skillForm.channel}
                onChange={(e) => setSkillForm((p) => ({ ...p, channel: e.target.value as OutreachChannel }))}
              >
                {CHANNEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <Input
            label="Short Description"
            value={skillForm.description}
            onChange={(e) => setSkillForm((p) => ({ ...p, description: e.target.value }))}
          />

          <Textarea
            label="Markdown System Prompt"
            required
            rows={5}
            value={skillForm.systemPrompt}
            onChange={(e) => setSkillForm((p) => ({ ...p, systemPrompt: e.target.value }))}
            className="font-mono text-xs"
          />

          <Textarea
            label="Portfolio / Proof Links (one per line)"
            rows={2}
            placeholder="https://avunorstudio.com/work/project-a"
            value={skillForm.portfolioLinksText}
            onChange={(e) => setSkillForm((p) => ({ ...p, portfolioLinksText: e.target.value }))}
          />

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#111827]">
                Sequence Steps ({skillForm.sequenceSteps.length})
              </p>
              <Button variant="secondary" size="sm" onClick={addSkillStep}>
                <Plus className="h-3.5 w-3.5" />
                Add Step
              </Button>
            </div>

            {skillForm.sequenceSteps.map((step, idx) => (
              <div
                key={idx}
                className="space-y-2.5 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#111827]">
                    Step {idx + 1}
                  </span>
                  {skillForm.sequenceSteps.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => removeSkillStep(idx)}
                      className="text-xs text-[#DC2626] hover:underline"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <Input
                    label="Day Offset"
                    type="number"
                    min={0}
                    value={String(step.dayOffset)}
                    onChange={(e) =>
                      updateSkillStep(idx, {
                        dayOffset: Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                      })
                    }
                  />
                  <Select
                    label="Channel"
                    value={step.channel}
                    onChange={(e) =>
                      updateSkillStep(idx, {
                        channel: e.target.value as Exclude<OutreachChannel, 'multi'>,
                      })
                    }
                  >
                    {STEP_CHANNEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                  <div className="col-span-2 sm:col-span-1">
                    <Input
                      label="Goal"
                      value={step.goal}
                      onChange={(e) => updateSkillStep(idx, { goal: e.target.value })}
                    />
                  </div>
                </div>
                {step.channel === 'email' ? (
                  <Input
                    label="Subject Hint"
                    value={step.subjectHint ?? ''}
                    onChange={(e) => updateSkillStep(idx, { subjectHint: e.target.value })}
                  />
                ) : null}
                <Textarea
                  label="Step Instructions"
                  rows={2}
                  value={step.instructions}
                  onChange={(e) => updateSkillStep(idx, { instructions: e.target.value })}
                />
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}

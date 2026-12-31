import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { upload } from '@vercel/blob/client';
import {
  AlertCircle,
  BarChart3,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Globe,
  Heart,
  Layers,
  Link2,
  Lock,
  MessageCircle,
  Pencil,
  PlayCircle,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
  Unlink,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import type {
  ClientDTO,
  InstagramMediaDTO,
  PendingSocialChannelDTO,
  ProjectDTO,
  SocialChannelDTO,
  SocialMediaType,
  SocialPlatform,
  SocialPostDTO,
  YouTubePrivacyStatus,
  YouTubeVideoDTO,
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
  StatusPill,
  Textarea,
  cn,
} from '../components/Ui';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList, getStoredDevRole } from '../lib/api';
import { formatDate, formatDateTime, labelize } from '../lib/format';

type WorkspaceTab = 'queue' | 'drafts' | 'sent' | 'calendar' | 'analytics' | 'mcp';
type VideoSourceMode = 'blob' | 'youtube_direct' | 'url';
type CalendarRange = '7d' | '30d' | 'all';
type ComposerMode = 'draft' | 'schedule' | 'publish_now';

interface SocialConfig {
  youtubeConfigured: boolean;
  instagramConfigured: boolean;
  mediaUploadConfigured: boolean;
  mcpConfigured: boolean;
  mcpEndpoint: string;
}

interface SocialOverviewResponse {
  channels: SocialChannelDTO[];
  posts: SocialPostDTO[];
  config: SocialConfig;
}

interface PendingChannelsResponse {
  platform: SocialPlatform | null;
  clientId: string | null;
  channels: PendingSocialChannelDTO[];
}

interface ChannelVideosResponse {
  platform: 'youtube';
  videos: YouTubeVideoDTO[];
}

interface ChannelMediaResponse {
  platform: 'instagram';
  media: InstagramMediaDTO[];
}

interface ConnectUrlResponse {
  url: string;
}

interface YouTubeUploadSessionResponse {
  post: SocialPostDTO;
  uploadUrl: string;
}

interface YouTubeUploadCompleteResponse {
  post: SocialPostDTO;
}

interface CreatePostsResponse {
  posts: SocialPostDTO[];
}

interface SinglePostResponse {
  post: SocialPostDTO;
}

interface SingleChannelResponse {
  channel: SocialChannelDTO;
}

interface ClerkWindowSession {
  session?: {
    getToken?: () => Promise<string | null>;
  } | null;
}

interface WindowWithClerk {
  Clerk?: ClerkWindowSession;
}

interface ComposerFormState {
  channelIds: string[];
  title: string;
  caption: string;
  mediaType: SocialMediaType;
  tagsInput: string;
  privacyStatus: YouTubePrivacyStatus;
  shareToFeed: boolean;
  mediaUrl: string;
  scheduledForLocal: string;
  projectId: string;
  sourceMode: VideoSourceMode;
}

const DEFAULT_CONFIG: SocialConfig = {
  youtubeConfigured: false,
  instagramConfigured: false,
  mediaUploadConfigured: false,
  mcpConfigured: false,
  mcpEndpoint: '/api/mcp',
};

const EMPTY_COMPOSER: ComposerFormState = {
  channelIds: [],
  title: '',
  caption: '',
  mediaType: 'video',
  tagsInput: '',
  privacyStatus: 'public',
  shareToFeed: true,
  mediaUrl: '',
  scheduledForLocal: '',
  projectId: '',
  sourceMode: 'url',
};

interface McpToolDoc {
  name: string;
  scope: 'Read' | 'Publish';
  description: string;
  args: string;
}

const MCP_TOOL_DOCS: readonly McpToolDoc[] = [
  {
    name: 'social_list_channels',
    scope: 'Read',
    description:
      'List all connected YouTube and Instagram channels in Avunor Ops with follower/subscriber counts, views, and handles.',
    args: 'platform?: "youtube" | "instagram"',
  },
  {
    name: 'youtube_list_videos',
    scope: 'Read',
    description:
      'List recent videos from a connected YouTube channel with live view, like, and comment counts.',
    args: 'channelId?: uuid, maxResults?: 1–50',
  },
  {
    name: 'youtube_upload_video',
    scope: 'Publish',
    description:
      'Upload or schedule a YouTube video from a public HTTPS video URL to a connected YouTube channel.',
    args: 'videoUrl, title, channelId?, description?, tags?, privacyStatus?, scheduledFor?',
  },
  {
    name: 'instagram_list_media',
    scope: 'Read',
    description:
      'List recent Instagram media and Reels from a connected Instagram account with live views, reach, likes, and comments.',
    args: 'channelId?: uuid, limit?: 1–50',
  },
  {
    name: 'instagram_publish_reel',
    scope: 'Publish',
    description:
      'Publish or schedule an Instagram Reel from a public HTTPS video URL to a connected Instagram Business/Creator account.',
    args: 'videoUrl, channelId?, caption?, shareToFeed?, scheduledFor?',
  },
  {
    name: 'social_list_queue',
    scope: 'Read',
    description:
      'List social posts in the Avunor Ops queue/history (draft, scheduled, publishing, published, failed).',
    args: 'channelId?: uuid, status?: SocialPostStatus',
  },
  {
    name: 'avunor_list_tasks',
    scope: 'Read',
    description: 'List project Kanban tasks in Avunor Ops.',
    args: 'projectId?: uuid, columnStatus?: TaskColumnStatus',
  },
];

function formatCompactNumber(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return new Intl.NumberFormat('en-IN').format(safe);
}

function formatExactNumber(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat('en-IN').format(safe);
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatIsoDuration(duration?: string | null): string | null {
  if (!duration) return null;
  const match = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  const hours = Number.parseInt(match[1] ?? '0', 10);
  const minutes = Number.parseInt(match[2] ?? '0', 10);
  const seconds = Number.parseInt(match[3] ?? '0', 10);
  const secStr = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${secStr}`;
  }
  return `${minutes}:${secStr}`;
}

function toDateTimeLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultScheduleLocalInput(): string {
  const date = new Date(Date.now() + 2 * 60 * 60 * 1000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  return toDateTimeLocalInput(date.toISOString());
}

function localInputToIso(value: string): string | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function getChannelInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CH';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function getReadableOAuthError(raw: string): string {
  const normalized = raw.trim();
  switch (normalized) {
    case 'missing_state':
      return 'OAuth session cookie was missing or expired. Please try connecting the channel again.';
    case 'invalid_state':
      return 'Could not verify the OAuth callback state. Please restart the connection flow.';
    case 'state_mismatch':
      return 'Security state mismatch during OAuth callback. Please try again.';
    case 'missing_verifier':
      return 'YouTube PKCE verifier was missing from the session. Please try again.';
    case 'no_channels_found':
      return 'No eligible YouTube channels or Instagram Business/Creator accounts were found for that login.';
    case 'access_denied':
      return 'Connection was cancelled or denied during authorization.';
    default:
      return normalized.replace(/_/g, ' ');
  }
}

function getDateBucketKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateBucketHeading(bucketKey: string): string {
  const parts = bucketKey.split('-').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return bucketKey;
  const target = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  const label = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(target);
  if (diffDays === 0) return `Today · ${label}`;
  if (diffDays === 1) return `Tomorrow · ${label}`;
  if (diffDays === -1) return `Yesterday · ${label}`;
  return label;
}

function formatTimeOnly(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function sanitizeBlobFilename(name: string): string {
  const trimmed = name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `social/${Date.now()}-${trimmed || 'video.mp4'}`;
}

async function getBlobUploadHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const clerkObj = (window as unknown as WindowWithClerk).Clerk;
  if (clerkObj?.session?.getToken) {
    try {
      const token = await clerkObj.session.getToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Proceed without token if session lookup fails
    }
  }
  const devRole = getStoredDevRole();
  if (devRole) {
    headers['X-Dev-Role'] = devRole;
  }
  return headers;
}

function uploadVideoToYouTubeResumable(
  uploadUrl: string,
  file: File,
  onProgress: (percent: number) => void,
): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');

    xhr.upload.onprogress = (event: ProgressEvent<EventTarget>) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        try {
          const parsed = JSON.parse(xhr.responseText) as { id?: unknown };
          if (typeof parsed.id === 'string' && parsed.id.trim()) {
            resolve({ id: parsed.id.trim() });
            return;
          }
        } catch {
          // Fall through to descriptive error
        }
        reject(new Error('YouTube finished receiving the file, but no video ID was returned.'));
      } else {
        let message = `YouTube upload failed (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText) as {
            error?: { message?: string } | string;
          };
          if (typeof parsed.error === 'string') {
            message = parsed.error;
          } else if (parsed.error && typeof parsed.error.message === 'string') {
            message = parsed.error.message;
          }
        } catch {
          // Keep status message
        }
        reject(new Error(message));
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          'Network error during direct YouTube upload. Check your connection or CORS settings and try again.',
        ),
      );
    };

    xhr.onabort = () => {
      reject(new Error('Upload was cancelled.'));
    };

    xhr.send(file);
  });
}

function PlatformIcon({ platform, className }: { platform: SocialPlatform; className?: string }) {
  if (platform === 'youtube') {
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={cn('h-3.5 w-3.5 shrink-0', className)}
        fill="currentColor"
      >
        <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn('h-3.5 w-3.5 shrink-0', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function PlatformDot({ platform, size = 'sm' }: { platform: SocialPlatform; size?: 'sm' | 'md' }) {
  return (
    <span
      title={platform === 'youtube' ? 'YouTube' : 'Instagram'}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full text-white',
        size === 'sm' ? 'h-4 w-4' : 'h-5 w-5',
        platform === 'youtube'
          ? 'bg-[#DC2626]'
          : 'bg-gradient-to-tr from-[#F59E0B] via-[#EC4899] to-[#8B5CF6]',
      )}
    >
      <PlatformIcon platform={platform} className={size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
    </span>
  );
}

function ChannelAvatar({
  displayName,
  avatarUrl,
  platform,
  size = 'md',
}: {
  displayName: string;
  avatarUrl: string | null;
  platform: SocialPlatform;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [imgFailed, setImgFailed] = useState(false);

  const dims = size === 'sm' ? 'h-8 w-8 text-[11px]' : size === 'lg' ? 'h-12 w-12 text-sm' : 'h-9 w-9 text-xs';

  return (
    <div className={cn('relative shrink-0', dims)}>
      {avatarUrl && !imgFailed ? (
        <img
          src={avatarUrl}
          alt={displayName}
          onError={() => setImgFailed(true)}
          className="h-full w-full rounded-full border border-[#E5E5E0] object-cover"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-full border border-[#E5E5E0] bg-[#F4F4F1] font-semibold text-[#3F3F46]">
          {getChannelInitials(displayName)}
        </div>
      )}
      <span className="absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-white">
        <PlatformDot platform={platform} size="sm" />
      </span>
    </div>
  );
}

function SuccessBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-sm text-[#065F46]">
      <div className="flex items-start gap-2">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
        <span>{message}</span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="text-[#065F46]/80 hover:text-[#065F46]"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

export function SocialPage() {
  const { can } = usePermissions();
  const canView = can('social.view');
  const canPublish = can('social.publish');

  const [channels, setChannels] = useState<SocialChannelDTO[]>([]);
  const [posts, setPosts] = useState<SocialPostDTO[]>([]);
  const [config, setConfig] = useState<SocialConfig>(DEFAULT_CONFIG);
  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedChannelId, setSelectedChannelId] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('queue');
  const [calendarRange, setCalendarRange] = useState<CalendarRange>('30d');

  // Channel actions
  const [syncingChannelId, setSyncingChannelId] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<SocialChannelDTO | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  // Post actions
  const [busyPostId, setBusyPostId] = useState<string | null>(null);
  const [deletePostTarget, setDeletePostTarget] = useState<SocialPostDTO | null>(null);
  const [deletingPost, setDeletingPost] = useState(false);

  // Connect Channel Modal
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectClientId, setConnectClientId] = useState('');
  const [connectingPlatform, setConnectingPlatform] = useState<SocialPlatform | null>(null);

  // Buffer-style Channel Picker Modal (after OAuth ?select_channels=1)
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerPlatform, setPickerPlatform] = useState<SocialPlatform | null>(null);
  const [pickerChannels, setPickerChannels] = useState<PendingSocialChannelDTO[]>([]);
  const [pickerSelectedIds, setPickerSelectedIds] = useState<string[]>([]);
  const [pickerClientId, setPickerClientId] = useState('');
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerSaving, setPickerSaving] = useState(false);

  // Analytics tab state
  const [analyticsChannelId, setAnalyticsChannelId] = useState<string>('');
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [youtubeVideos, setYoutubeVideos] = useState<YouTubeVideoDTO[]>([]);
  const [instagramMedia, setInstagramMedia] = useState<InstagramMediaDTO[]>([]);
  const [analyticsPlatform, setAnalyticsPlatform] = useState<SocialPlatform | null>(null);

  // Composer Modal (Create / Edit)
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<SocialPostDTO | null>(null);
  const [composer, setComposer] = useState<ComposerFormState>(EMPTY_COMPOSER);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerSaving, setComposerSaving] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadStatusLabel, setUploadStatusLabel] = useState<string | null>(null);
  const [blobUploading, setBlobUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // MCP copy feedback
  const [copiedKey, setCopiedKey] = useState<'endpoint' | 'config' | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overview, clientsRes, projectsRes] = await Promise.all([
        apiFetch<SocialOverviewResponse>('/api/v1/social/overview'),
        apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients').catch(() => []),
        apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects').catch(() => []),
      ]);
      setChannels(overview.channels);
      setPosts(overview.posts);
      setConfig(overview.config);
      setClients(extractList<ClientDTO>(clientsRes, 'clients'));
      setProjects(extractList<ProjectDTO>(projectsRes, 'projects'));

      setSelectedChannelId((prev) => {
        if (prev === 'all') return 'all';
        return overview.channels.some((ch) => ch.id === prev) ? prev : 'all';
      });
      setAnalyticsChannelId((prev) => {
        if (prev && overview.channels.some((ch) => ch.id === prev)) return prev;
        return overview.channels[0]?.id ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load social hub.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPendingChannels = useCallback(async () => {
    setPickerLoading(true);
    setPickerOpen(true);
    setError(null);
    try {
      const res = await apiFetch<PendingChannelsResponse>('/api/v1/social/pending-channels');
      setPickerPlatform(res.platform);
      setPickerChannels(res.channels);
      setPickerClientId(res.clientId ?? '');
      const defaults = res.channels
        .filter((ch) => !ch.alreadyConnected)
        .map((ch) => ch.externalAccountId);
      setPickerSelectedIds(
        defaults.length > 0 ? defaults : res.channels.map((ch) => ch.externalAccountId),
      );
      if (res.channels.length === 0) {
        setPickerOpen(false);
        setError('No pending channels were found. Your selection session may have expired.');
      }
    } catch (err) {
      setPickerOpen(false);
      setError(err instanceof Error ? err.message : 'Unable to load discovered channels.');
    } finally {
      setPickerLoading(false);
    }
  }, []);

  // Load initial data
  useEffect(() => {
    if (!canView) return;
    void loadOverview();
  }, [canView, loadOverview]);

  // Handle OAuth callback query parameters on mount
  useEffect(() => {
    if (!canView) return;
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const selectChannels = params.get('select_channels');
    const oauthError = params.get('error');

    if (!connected && !selectChannels && !oauthError) return;

    if (connected === '1') {
      setNotice('Channel connected successfully!');
    }
    if (oauthError) {
      setError(getReadableOAuthError(oauthError));
    }
    if (selectChannels === '1' && canPublish) {
      void loadPendingChannels();
    }

    params.delete('connected');
    params.delete('select_channels');
    params.delete('error');
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);
  }, [canView, canPublish, loadPendingChannels]);

  // Keep analytics channel in sync when sidebar selection narrows to one channel
  useEffect(() => {
    if (selectedChannelId !== 'all') {
      setAnalyticsChannelId(selectedChannelId);
    }
  }, [selectedChannelId]);

  const loadAnalyticsVideos = useCallback(async (channelId: string) => {
    if (!channelId) return;
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      const res = await apiFetch<ChannelVideosResponse | ChannelMediaResponse>(
        `/api/v1/social/channels/${encodeURIComponent(channelId)}/videos?limit=24`,
      );
      if (res.platform === 'youtube') {
        setAnalyticsPlatform('youtube');
        setYoutubeVideos(res.videos);
        setInstagramMedia([]);
      } else {
        setAnalyticsPlatform('instagram');
        setInstagramMedia(res.media);
        setYoutubeVideos([]);
      }
      // Refresh channel stats silently
      const overview = await apiFetch<SocialOverviewResponse>('/api/v1/social/overview').catch(
        () => null,
      );
      if (overview) {
        setChannels(overview.channels);
        setPosts(overview.posts);
        setConfig(overview.config);
      }
    } catch (err) {
      setAnalyticsError(err instanceof Error ? err.message : 'Unable to fetch live channel metrics.');
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canView || activeTab !== 'analytics' || !analyticsChannelId) return;
    void loadAnalyticsVideos(analyticsChannelId);
  }, [canView, activeTab, analyticsChannelId, loadAnalyticsVideos]);

  const channelById = useMemo(() => {
    const map = new Map<string, SocialChannelDTO>();
    for (const ch of channels) map.set(ch.id, ch);
    return map;
  }, [channels]);

  const selectedChannel =
    selectedChannelId === 'all' ? null : (channelById.get(selectedChannelId) ?? null);

  const analyticsChannel = channelById.get(analyticsChannelId) ?? null;

  const filteredPosts = useMemo(() => {
    if (selectedChannelId === 'all') return posts;
    return posts.filter((p) => p.channelId === selectedChannelId);
  }, [posts, selectedChannelId]);

  const queuePosts = useMemo(
    () =>
      filteredPosts
        .filter((p) => p.status === 'scheduled' || p.status === 'uploading' || p.status === 'publishing')
        .sort((a, b) => {
          const at = a.scheduledFor ? new Date(a.scheduledFor).getTime() : Number.MAX_SAFE_INTEGER;
          const bt = b.scheduledFor ? new Date(b.scheduledFor).getTime() : Number.MAX_SAFE_INTEGER;
          return at - bt;
        }),
    [filteredPosts],
  );

  const draftPosts = useMemo(
    () => filteredPosts.filter((p) => p.status === 'draft'),
    [filteredPosts],
  );

  const sentPosts = useMemo(
    () =>
      filteredPosts
        .filter((p) => p.status === 'published' || p.status === 'failed')
        .sort((a, b) => {
          const at = new Date(a.publishedAt ?? a.updatedAt).getTime();
          const bt = new Date(b.publishedAt ?? b.updatedAt).getTime();
          return bt - at;
        }),
    [filteredPosts],
  );

  const calendarGroups = useMemo(() => {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const maxFutureMs =
      calendarRange === '7d'
        ? startToday + 7 * 86_400_000
        : calendarRange === '30d'
          ? startToday + 30 * 86_400_000
          : Number.POSITIVE_INFINITY;
    const minPastMs =
      calendarRange === '7d'
        ? startToday - 7 * 86_400_000
        : calendarRange === '30d'
          ? startToday - 30 * 86_400_000
          : Number.NEGATIVE_INFINITY;

    const relevant = filteredPosts.filter((p) => {
      if (p.status === 'draft') return false;
      const refIso = p.scheduledFor ?? p.publishedAt ?? p.createdAt;
      const t = new Date(refIso).getTime();
      if (Number.isNaN(t)) return false;
      return t >= minPastMs && t <= maxFutureMs;
    });

    const buckets = new Map<string, SocialPostDTO[]>();
    for (const post of relevant) {
      const refIso = post.scheduledFor ?? post.publishedAt ?? post.createdAt;
      const key = getDateBucketKey(refIso);
      const list = buckets.get(key) ?? [];
      list.push(post);
      buckets.set(key, list);
    }

    return [...buckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dateKey, items]) => ({
        dateKey,
        heading: formatDateBucketHeading(dateKey),
        items: items.sort((a, b) => {
          const at = new Date(a.scheduledFor ?? a.publishedAt ?? a.createdAt).getTime();
          const bt = new Date(b.scheduledFor ?? b.publishedAt ?? b.createdAt).getTime();
          return at - bt;
        }),
      }));
  }, [filteredPosts, calendarRange]);

  const totals = useMemo(() => {
    const scope = selectedChannel ? [selectedChannel] : channels;
    return {
      followers: scope.reduce((sum, ch) => sum + ch.followersCount, 0),
      views: scope.reduce((sum, ch) => sum + ch.totalViewsCount, 0),
      media: scope.reduce((sum, ch) => sum + ch.mediaCount, 0),
    };
  }, [channels, selectedChannel]);

  const mcpEndpointDisplay = useMemo(() => {
    if (config.mcpEndpoint.startsWith('http://') || config.mcpEndpoint.startsWith('https://')) {
      return config.mcpEndpoint;
    }
    return `${window.location.origin}${config.mcpEndpoint.startsWith('/') ? '' : '/'}${config.mcpEndpoint}`;
  }, [config.mcpEndpoint]);

  const mcpConfigJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'avunor-ops': {
              url: mcpEndpointDisplay,
              headers: {
                Authorization: 'Bearer <YOUR_MCP_API_TOKEN>',
              },
            },
          },
        },
        null,
        2,
      ),
    [mcpEndpointDisplay],
  );

  // Selected target channels in composer
  const composerSelectedChannels = useMemo(
    () => composer.channelIds.map((id) => channelById.get(id)).filter((ch): ch is SocialChannelDTO => Boolean(ch)),
    [composer.channelIds, channelById],
  );
  const composerHasYouTube = composerSelectedChannels.some((ch) => ch.platform === 'youtube');
  const composerHasInstagram = composerSelectedChannels.some((ch) => ch.platform === 'instagram');
  const canUseDirectYouTubeUpload =
    !editingPost &&
    composerSelectedChannels.length === 1 &&
    composerSelectedChannels[0]?.platform === 'youtube';

  const openCreateComposer = () => {
    const defaultChannelIds =
      selectedChannelId !== 'all'
        ? [selectedChannelId]
        : channels.length === 1
          ? [channels[0]!.id]
          : [];
    const firstChannel = defaultChannelIds[0] ? channelById.get(defaultChannelIds[0]) : undefined;
    const defaultSource: VideoSourceMode = config.mediaUploadConfigured
      ? 'blob'
      : firstChannel?.platform === 'youtube' && defaultChannelIds.length === 1
        ? 'youtube_direct'
        : 'url';
    setEditingPost(null);
    setComposer({
      ...EMPTY_COMPOSER,
      channelIds: defaultChannelIds,
      mediaType: firstChannel?.platform === 'instagram' ? 'reel' : 'video',
      scheduledForLocal: defaultScheduleLocalInput(),
      sourceMode: defaultSource,
    });
    setSelectedFile(null);
    setUploadProgress(null);
    setUploadStatusLabel(null);
    setComposerError(null);
    setComposerOpen(true);
  };

  const openEditComposer = (post: SocialPostDTO) => {
    setEditingPost(post);
    setComposer({
      channelIds: post.channelId ? [post.channelId] : [],
      title: post.title,
      caption: post.caption ?? '',
      mediaType: post.mediaType,
      tagsInput: post.tags.join(', '),
      privacyStatus: post.privacyStatus,
      shareToFeed: post.shareToFeed,
      mediaUrl: post.mediaUrl ?? '',
      scheduledForLocal: toDateTimeLocalInput(post.scheduledFor) || defaultScheduleLocalInput(),
      projectId: post.projectId ?? '',
      sourceMode: config.mediaUploadConfigured ? 'blob' : 'url',
    });
    setSelectedFile(null);
    setUploadProgress(null);
    setUploadStatusLabel(null);
    setComposerError(null);
    setComposerOpen(true);
  };

  const handleConnectPlatform = async (platform: SocialPlatform) => {
    setConnectingPlatform(platform);
    setError(null);
    try {
      const qs = connectClientId ? `?clientId=${encodeURIComponent(connectClientId)}` : '';
      const res = await apiFetch<ConnectUrlResponse>(`/api/v1/social/connect/${platform}${qs}`);
      window.location.href = res.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to start ${labelize(platform)} connection.`);
      setConnectingPlatform(null);
    }
  };

  const handleConfirmPendingChannels = async () => {
    if (pickerSelectedIds.length === 0) return;
    setPickerSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ channels: SocialChannelDTO[] }>(
        '/api/v1/social/pending-channels/confirm',
        {
          method: 'POST',
          body: JSON.stringify({
            externalAccountIds: pickerSelectedIds,
            clientId: pickerClientId || null,
          }),
        },
      );
      setPickerOpen(false);
      setNotice(`Connected ${res.channels.length} ${pickerPlatform === 'instagram' ? 'Instagram' : 'YouTube'} channel(s)!`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect selected channels.');
    } finally {
      setPickerSaving(false);
    }
  };

  const handleSyncChannel = async (channel: SocialChannelDTO) => {
    setSyncingChannelId(channel.id);
    setError(null);
    try {
      const res = await apiFetch<SingleChannelResponse>(
        `/api/v1/social/channels/${encodeURIComponent(channel.id)}/sync`,
        { method: 'POST' },
      );
      setChannels((prev) => prev.map((ch) => (ch.id === channel.id ? res.channel : ch)));
      setNotice(`Synced stats for ${res.channel.displayName}.`);
      if (activeTab === 'analytics' && analyticsChannelId === channel.id) {
        void loadAnalyticsVideos(channel.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to sync ${channel.displayName}.`);
    } finally {
      setSyncingChannelId(null);
    }
  };

  const handleDisconnectChannel = async () => {
    if (!disconnectTarget) return;
    setDisconnecting(true);
    setError(null);
    try {
      await apiFetch<{ ok: true; id: string }>(
        `/api/v1/social/channels/${encodeURIComponent(disconnectTarget.id)}`,
        { method: 'DELETE' },
      );
      setDisconnectTarget(null);
      setNotice(`Disconnected ${disconnectTarget.displayName}.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect channel.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handlePublishNowPost = async (post: SocialPostDTO) => {
    setBusyPostId(post.id);
    setError(null);
    try {
      const res = await apiFetch<SinglePostResponse>(
        `/api/v1/social/posts/${encodeURIComponent(post.id)}/publish`,
        { method: 'POST' },
      );
      setPosts((prev) => prev.map((p) => (p.id === post.id ? res.post : p)));
      if (res.post.status === 'published') {
        setNotice(`Published "${res.post.title}"!`);
      } else {
        setError(res.post.errorMessage ?? `Failed to publish "${res.post.title}".`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish post.');
    } finally {
      setBusyPostId(null);
    }
  };

  const handleDeletePost = async () => {
    if (!deletePostTarget) return;
    setDeletingPost(true);
    setError(null);
    try {
      await apiFetch<{ ok: true; id: string }>(
        `/api/v1/social/posts/${encodeURIComponent(deletePostTarget.id)}`,
        { method: 'DELETE' },
      );
      setPosts((prev) => prev.filter((p) => p.id !== deletePostTarget.id));
      setDeletePostTarget(null);
      setNotice('Post deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete post.');
    } finally {
      setDeletingPost(false);
    }
  };

  const handleCopyText = async (text: string, key: 'endpoint' | 'config') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      setError('Clipboard access was denied. Please select and copy manually.');
    }
  };

  const handleBlobFileSelected = async (file: File) => {
    setSelectedFile(file);
    setComposerError(null);
    if (!config.mediaUploadConfigured) {
      setComposerError('Direct media staging is not configured yet. Set MEDIA_BLOB_READ_WRITE_TOKEN to enable Vercel Blob uploads.');
      return;
    }

    setBlobUploading(true);
    setUploadProgress(0);
    setUploadStatusLabel(`Uploading ${file.name} (${formatFileSize(file.size)})…`);
    try {
      const headers = await getBlobUploadHeaders();
      const result = await upload(sanitizeBlobFilename(file.name), file, {
        access: 'public',
        handleUploadUrl: '/api/v1/social/media-upload-token',
        contentType: file.type || 'video/mp4',
        multipart: file.size > 5 * 1024 * 1024,
        headers,
        onUploadProgress: (progress) => {
          setUploadProgress(Math.round(progress.percentage));
        },
      });
      setComposer((prev) => ({ ...prev, mediaUrl: result.url }));
      setUploadProgress(100);
      setUploadStatusLabel(`Uploaded & ready (${formatFileSize(file.size)})`);
    } catch (err) {
      setUploadProgress(null);
      setUploadStatusLabel(null);
      setComposerError(err instanceof Error ? err.message : 'Direct media upload failed.');
    } finally {
      setBlobUploading(false);
    }
  };

  const handleSubmitComposer = async (mode: ComposerMode) => {
    setComposerError(null);
    const title = composer.title.trim();
    if (!title) {
      setComposerError('Title is required.');
      return;
    }

    const tags = composer.tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 30);

    if (editingPost) {
      const scheduledIso =
        mode === 'schedule' ? localInputToIso(composer.scheduledForLocal) : null;
      if (mode === 'schedule' && !scheduledIso) {
        setComposerError('Choose a valid schedule date and time.');
        return;
      }

      setComposerSaving(true);
      try {
        const res = await apiFetch<SinglePostResponse>(
          `/api/v1/social/posts/${encodeURIComponent(editingPost.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              title,
              caption: composer.caption.trim() || null,
              tags,
              privacyStatus: composer.privacyStatus,
              shareToFeed: composer.shareToFeed,
              mediaUrl: composer.mediaUrl.trim() || null,
              mediaType: composer.mediaType,
              status: mode === 'schedule' ? 'scheduled' : 'draft',
              scheduledFor: mode === 'schedule' ? scheduledIso : null,
              projectId: composer.projectId || null,
            }),
          },
        );

        let finalPost = res.post;
        if (mode === 'publish_now') {
          if (!finalPost.mediaUrl) {
            setComposerError('Provide a video URL or upload a file before publishing.');
            setComposerSaving(false);
            return;
          }
          const pubRes = await apiFetch<SinglePostResponse>(
            `/api/v1/social/posts/${encodeURIComponent(finalPost.id)}/publish`,
            { method: 'POST' },
          );
          finalPost = pubRes.post;
        }

        setPosts((prev) => prev.map((p) => (p.id === finalPost.id ? finalPost : p)));
        setComposerOpen(false);
        setNotice(
          mode === 'publish_now'
            ? finalPost.status === 'published'
              ? `Published "${finalPost.title}"!`
              : `Saved, but publish reported: ${finalPost.errorMessage ?? 'error'}`
            : mode === 'schedule'
              ? `Updated schedule for "${finalPost.title}".`
              : `Updated draft "${finalPost.title}".`,
        );
      } catch (err) {
        setComposerError(err instanceof Error ? err.message : 'Unable to save post changes.');
      } finally {
        setComposerSaving(false);
      }
      return;
    }

    // Creating new post(s)
    if (composer.channelIds.length === 0) {
      setComposerError('Select at least one target channel.');
      return;
    }

    // Direct Browser -> YouTube Resumable Upload flow
    if (composer.sourceMode === 'youtube_direct' && mode === 'publish_now') {
      if (!canUseDirectYouTubeUpload) {
        setComposerError('Direct YouTube resumable upload supports targeting a single YouTube channel.');
        return;
      }
      if (!selectedFile) {
        setComposerError('Choose a video file from your device to upload directly to YouTube.');
        return;
      }
      const targetChannel = composerSelectedChannels[0]!;
      setComposerSaving(true);
      setUploadProgress(0);
      setUploadStatusLabel('Creating YouTube upload session…');
      try {
        const session = await apiFetch<YouTubeUploadSessionResponse>(
          '/api/v1/social/youtube/upload-session',
          {
            method: 'POST',
            body: JSON.stringify({
              channelId: targetChannel.id,
              title: title.slice(0, 100),
              description: composer.caption.trim() || undefined,
              tags: tags.length > 0 ? tags : undefined,
              privacyStatus: composer.privacyStatus,
              contentType: selectedFile.type || 'video/mp4',
              contentLength: selectedFile.size,
              mediaType: composer.mediaType === 'short' ? 'short' : 'video',
              clientId: targetChannel.clientId,
              projectId: composer.projectId || null,
            }),
          },
        );

        setUploadStatusLabel(`Streaming directly to YouTube (${formatFileSize(selectedFile.size)})…`);
        const ytResult = await uploadVideoToYouTubeResumable(
          session.uploadUrl,
          selectedFile,
          (pct) => {
            setUploadProgress(pct);
          },
        );

        setUploadStatusLabel('Finalizing video record…');
        const complete = await apiFetch<YouTubeUploadCompleteResponse>(
          '/api/v1/social/youtube/upload-complete',
          {
            method: 'POST',
            body: JSON.stringify({
              postId: session.post.id,
              externalId: ytResult.id,
              externalUrl: `https://www.youtube.com/watch?v=${ytResult.id}`,
            }),
          },
        );

        setPosts((prev) => [complete.post, ...prev]);
        setComposerOpen(false);
        setActiveTab('sent');
        setNotice(`Uploaded & published "${complete.post.title}" directly to YouTube!`);
      } catch (err) {
        setComposerError(err instanceof Error ? err.message : 'Direct YouTube upload failed.');
        setUploadStatusLabel(null);
        setUploadProgress(null);
      } finally {
        setComposerSaving(false);
      }
      return;
    }

    const scheduledIso =
      mode === 'schedule' ? localInputToIso(composer.scheduledForLocal) : null;
    if (mode === 'schedule' && !scheduledIso) {
      setComposerError('Choose a valid schedule date and time.');
      return;
    }

    const mediaUrl = composer.mediaUrl.trim() || null;
    if (mode === 'publish_now' && !mediaUrl) {
      setComposerError('Upload a video or paste a public HTTPS video URL before publishing.');
      return;
    }
    if (composer.sourceMode === 'youtube_direct' && mode !== 'publish_now') {
      setComposerError(
        'Direct YouTube resumable upload publishes immediately. To schedule or save a draft, upload to Media Staging or paste an HTTPS URL.',
      );
      return;
    }

    setComposerSaving(true);
    try {
      const res = await apiFetch<CreatePostsResponse>('/api/v1/social/posts', {
        method: 'POST',
        body: JSON.stringify({
          channelIds: composer.channelIds,
          title,
          caption: composer.caption.trim() || null,
          tags,
          privacyStatus: composer.privacyStatus,
          shareToFeed: composer.shareToFeed,
          mediaUrl,
          mediaType: composer.mediaType,
          mode,
          scheduledFor: mode === 'schedule' ? scheduledIso : null,
          projectId: composer.projectId || null,
        }),
      });

      setPosts((prev) => [...res.posts, ...prev]);
      setComposerOpen(false);
      if (mode === 'draft') {
        setActiveTab('drafts');
        setNotice(`Saved draft to ${res.posts.length} channel(s).`);
      } else if (mode === 'schedule') {
        setActiveTab('queue');
        setNotice(`Scheduled "${title}" across ${res.posts.length} channel(s).`);
      } else {
        setActiveTab('sent');
        const failedCount = res.posts.filter((p) => p.status === 'failed').length;
        if (failedCount > 0) {
          setError(
            `Published to ${res.posts.length - failedCount} channel(s), ${failedCount} failed. Review Sent / Published for details.`,
          );
        } else {
          setNotice(`Published "${title}" to ${res.posts.length} channel(s)!`);
        }
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Unable to save post.');
    } finally {
      setComposerSaving(false);
    }
  };

  if (!canView) {
    return <AccessDenied permission="social.view" />;
  }

  const tabs: Array<{ id: WorkspaceTab; label: string; count?: number; icon: typeof Clock }> = [
    { id: 'queue', label: 'Queue & Scheduled', count: queuePosts.length, icon: Clock },
    { id: 'drafts', label: 'Drafts', count: draftPosts.length, icon: FileText },
    { id: 'sent', label: 'Sent / Published', count: sentPosts.length, icon: Send },
    { id: 'calendar', label: 'Calendar', icon: CalendarDays },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'mcp', label: 'MCP Server', icon: Terminal },
  ];

  const renderPostCard = (post: SocialPostDTO, variant: 'queue' | 'draft' | 'sent') => {
    const channel = post.channelId ? channelById.get(post.channelId) : undefined;
    const isBusy = busyPostId === post.id;
    const canModify = canPublish && !isBusy;

    return (
      <Card key={post.id} className="transition-colors hover:border-[#D4D4CE]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <ChannelAvatar
              displayName={post.channelName ?? channel?.displayName ?? post.platform}
              avatarUrl={channel?.avatarUrl ?? null}
              platform={post.platform}
              size="md"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-[#111827]">
                  {post.channelName ?? channel?.displayName ?? labelize(post.platform)}
                </span>
                {(post.channelHandle ?? channel?.handle) ? (
                  <span className="truncate text-xs text-[#71717A]">
                    {post.channelHandle ?? channel?.handle}
                  </span>
                ) : null}
                <Badge tone="neutral" className="uppercase tracking-[0.04em]">
                  {post.mediaType}
                </Badge>
                <StatusPill status={post.status} />
                {post.platform === 'youtube' ? (
                  <Badge tone="neutral">
                    {post.privacyStatus === 'private' ? (
                      <Lock className="h-2.5 w-2.5" />
                    ) : (
                      <Globe className="h-2.5 w-2.5" />
                    )}
                    {labelize(post.privacyStatus)}
                  </Badge>
                ) : null}
              </div>

              <h3 className="mt-1.5 break-words text-sm font-semibold text-[#111827]">
                {post.title}
              </h3>

              {post.caption ? (
                <p className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-[#52525B]">
                  {post.caption}
                </p>
              ) : null}

              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#52525B] tabular-nums">
                {variant === 'queue' && post.scheduledFor ? (
                  <span className="inline-flex items-center gap-1 text-[#111827]">
                    <Clock className="h-3.5 w-3.5 text-[#71717A]" />
                    {formatDateTime(post.scheduledFor)}
                  </span>
                ) : null}
                {variant === 'draft' ? (
                  <span>Updated {formatDate(post.updatedAt)}</span>
                ) : null}
                {variant === 'sent' && post.publishedAt ? (
                  <span>Published {formatDateTime(post.publishedAt)}</span>
                ) : null}
                {post.mediaUrl ? (
                  <a
                    href={post.mediaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#52525B] underline decoration-[#D4D4CE] underline-offset-2 hover:text-[#111827]"
                  >
                    <Film className="h-3 w-3" />
                    Source video
                  </a>
                ) : null}
                {post.externalUrl ? (
                  <a
                    href={post.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[#111827] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    View on {post.platform === 'youtube' ? 'YouTube' : 'Instagram'}
                  </a>
                ) : null}
              </div>

              {variant === 'sent' && post.status === 'published' ? (
                <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-[#F0F0EB] pt-2.5 text-xs tabular-nums text-[#52525B]">
                  <span className="inline-flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5 text-[#71717A]" />
                    <strong className="font-semibold text-[#111827]">
                      {formatExactNumber(post.viewsCount)}
                    </strong>{' '}
                    views
                  </span>
                  {post.platform === 'instagram' && post.reachCount > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <Radio className="h-3.5 w-3.5 text-[#71717A]" />
                      <strong className="font-semibold text-[#111827]">
                        {formatExactNumber(post.reachCount)}
                      </strong>{' '}
                      reach
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1">
                    <Heart className="h-3.5 w-3.5 text-[#71717A]" />
                    <strong className="font-semibold text-[#111827]">
                      {formatExactNumber(post.likesCount)}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageCircle className="h-3.5 w-3.5 text-[#71717A]" />
                    <strong className="font-semibold text-[#111827]">
                      {formatExactNumber(post.commentsCount)}
                    </strong>
                  </span>
                </div>
              ) : null}

              {post.errorMessage ? (
                <div className="mt-2.5 flex items-start gap-2 rounded-[7px] border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-2 text-xs text-[#991B1B]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{post.errorMessage}</span>
                </div>
              ) : null}
            </div>
          </div>

          {canPublish ? (
            <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:flex-col sm:items-end lg:flex-row">
              {(variant === 'queue' && post.status === 'scheduled') || variant === 'draft' ? (
                <Button
                  size="sm"
                  onClick={() => void handlePublishNowPost(post)}
                  disabled={!canModify || !post.mediaUrl}
                  title={!post.mediaUrl ? 'Add a video URL or upload first' : 'Publish now'}
                >
                  <Send className="h-3.5 w-3.5" />
                  {isBusy ? 'Publishing…' : 'Publish Now'}
                </Button>
              ) : null}
              {variant === 'sent' && post.status === 'failed' ? (
                <Button
                  size="sm"
                  onClick={() => void handlePublishNowPost(post)}
                  disabled={!canModify}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {isBusy ? 'Retrying…' : 'Retry Publish'}
                </Button>
              ) : null}
              {variant !== 'sent' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openEditComposer(post)}
                  disabled={!canModify}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDeletePostTarget(post)}
                disabled={!canModify}
                aria-label={`Delete ${post.title}`}
                className="text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="sm:sr-only">Delete</span>
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
    );
  };

  return (
    <div className="min-w-0">
      <PageHeader
        title="Social Hub"
        description="Manage YouTube & Instagram channels, live video insights, scheduled queue, direct large uploads, and MCP publishing."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadOverview()}
              disabled={loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Refresh
            </Button>
            {canPublish ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setConnectClientId('');
                    setConnectOpen(true);
                  }}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Connect Channel
                </Button>
                <Button size="sm" onClick={openCreateComposer} disabled={channels.length === 0}>
                  <Plus className="h-3.5 w-3.5" />
                  New Video / Reel
                </Button>
              </>
            ) : null}
          </>
        }
      />

      {notice ? <SuccessBanner message={notice} onDismiss={() => setNotice(null)} /> : null}
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {/* Buffer-Style Split Layout: Channels Sidebar + Main Workspace */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        {/* Left Channels Column (horizontal chip bar on <lg, 270px sidebar on lg+) */}
        <aside className="min-w-0 shrink-0 lg:sticky lg:top-6 lg:w-[270px]">
          {/* Mobile / Tablet horizontal scrollable chip bar */}
          <div className="no-scrollbar -mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-2 lg:hidden">
            <button
              type="button"
              onClick={() => setSelectedChannelId('all')}
              className={cn(
                'inline-flex h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-medium transition-colors',
                selectedChannelId === 'all'
                  ? 'border-[#18181B] bg-[#18181B] text-white'
                  : 'border-[#E5E5E0] bg-white text-[#111827]',
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              All Channels
              <span className="tabular-nums opacity-75">{channels.length}</span>
            </button>
            {channels.map((ch) => {
              const active = selectedChannelId === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setSelectedChannelId(ch.id)}
                  className={cn(
                    'inline-flex h-10 shrink-0 items-center gap-2 rounded-full border pl-1.5 pr-3 text-xs font-medium transition-colors',
                    active
                      ? 'border-[#18181B] bg-[#18181B] text-white'
                      : 'border-[#E5E5E0] bg-white text-[#111827]',
                  )}
                >
                  <PlatformDot platform={ch.platform} size="md" />
                  <span className="max-w-[140px] truncate">{ch.displayName}</span>
                  <span className="tabular-nums opacity-75">
                    {formatCompactNumber(ch.followersCount)}
                  </span>
                </button>
              );
            })}
            {canPublish ? (
              <button
                type="button"
                onClick={() => {
                  setConnectClientId('');
                  setConnectOpen(true);
                }}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-dashed border-[#D4D4CE] bg-white px-3 text-xs font-medium text-[#52525B]"
              >
                <Plus className="h-3.5 w-3.5" />
                Connect
              </button>
            ) : null}
          </div>

          {/* Desktop Left Sidebar */}
          <div className="hidden space-y-2.5 lg:block">
            <div className="rounded-[10px] border border-[#E5E5E0] bg-white p-2.5">
              <div className="mb-2 flex items-center justify-between px-1.5 pt-0.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Channels ({channels.length})
                </span>
                {canPublish ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConnectClientId('');
                      setConnectOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[#111827] hover:bg-[#F4F4F1]"
                  >
                    <Plus className="h-3 w-3" />
                    Add
                  </button>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setSelectedChannelId('all')}
                className={cn(
                  'mb-1.5 flex w-full items-center justify-between rounded-[8px] border px-2.5 py-2 text-left transition-colors',
                  selectedChannelId === 'all'
                    ? 'border-[#18181B] bg-[#18181B] text-white'
                    : 'border-transparent bg-transparent text-[#111827] hover:bg-[#F7F7F5]',
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <div
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
                      selectedChannelId === 'all'
                        ? 'bg-white/15 text-white'
                        : 'bg-[#F4F4F1] text-[#3F3F46]',
                    )}
                  >
                    <Layers className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">All Channels</p>
                    <p
                      className={cn(
                        'truncate text-[11px] tabular-nums',
                        selectedChannelId === 'all' ? 'text-white/75' : 'text-[#71717A]',
                      )}
                    >
                      {formatCompactNumber(totals.followers)} audience
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-medium tabular-nums opacity-80">
                  {posts.length}
                </span>
              </button>

              {loading && channels.length === 0 ? (
                <div className="space-y-2 p-1">
                  {[1, 2].map((n) => (
                    <div key={n} className="h-16 animate-pulse rounded-[8px] bg-[#F4F4F1]" />
                  ))}
                </div>
              ) : channels.length === 0 ? (
                <div className="rounded-[8px] border border-dashed border-[#E5E5E0] bg-[#FAFAF8] px-3 py-5 text-center">
                  <p className="text-xs font-medium text-[#111827]">No channels connected</p>
                  <p className="mt-1 text-[11px] text-[#71717A]">
                    Connect YouTube or Instagram to schedule and track views.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {channels.map((ch) => {
                    const active = selectedChannelId === ch.id;
                    const syncing = syncingChannelId === ch.id;
                    return (
                      <div
                        key={ch.id}
                        className={cn(
                          'rounded-[8px] border p-2.5 transition-colors',
                          active
                            ? 'border-[#18181B] bg-[#FAFAF8]'
                            : 'border-[#EAEAE5] bg-white hover:border-[#D4D4CE]',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedChannelId(ch.id)}
                          className="flex w-full items-start gap-2.5 text-left"
                        >
                          <ChannelAvatar
                            displayName={ch.displayName}
                            avatarUrl={ch.avatarUrl}
                            platform={ch.platform}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-[#111827]">
                              {ch.displayName}
                            </p>
                            {ch.handle ? (
                              <p className="truncate text-[11px] text-[#71717A]">{ch.handle}</p>
                            ) : null}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              <Badge tone={ch.clientId ? 'blue' : 'neutral'} className="text-[10px]">
                                {ch.clientId ? (ch.clientName ?? 'Client') : 'Avunor Studio'}
                              </Badge>
                              <StatusPill
                                status={ch.status === 'connected' ? 'active' : 'expired'}
                                label={ch.status}
                              />
                            </div>
                          </div>
                        </button>

                        <div className="mt-2.5 flex items-center justify-between border-t border-[#F0F0EB] pt-2 text-[11px] text-[#52525B] tabular-nums">
                          <div className="flex items-center gap-2.5">
                            <span title={ch.platform === 'youtube' ? 'Subscribers' : 'Followers'}>
                              <strong className="font-semibold text-[#111827]">
                                {formatCompactNumber(ch.followersCount)}
                              </strong>{' '}
                              {ch.platform === 'youtube' ? 'subs' : 'foll.'}
                            </span>
                            {ch.totalViewsCount > 0 ? (
                              <span title="Total views">
                                <strong className="font-semibold text-[#111827]">
                                  {formatCompactNumber(ch.totalViewsCount)}
                                </strong>{' '}
                                views
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => void handleSyncChannel(ch)}
                              disabled={syncing}
                              title="Sync channel stats"
                              aria-label={`Sync ${ch.displayName}`}
                              className="flex h-6 w-6 items-center justify-center rounded text-[#52525B] hover:bg-[#EFEFEA] hover:text-[#111827] disabled:opacity-50"
                            >
                              <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
                            </button>
                            {canPublish ? (
                              <button
                                type="button"
                                onClick={() => setDisconnectTarget(ch)}
                                title="Disconnect channel"
                                aria-label={`Disconnect ${ch.displayName}`}
                                className="flex h-6 w-6 items-center justify-center rounded text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                              >
                                <Unlink className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {canPublish ? (
                <div className="mt-2.5 border-t border-[#F0F0EB] pt-2.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      setConnectClientId('');
                      setConnectOpen(true);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Connect Channel
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <section className="min-w-0 flex-1 space-y-4">
          {/* Quick Stat Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatTile
              label={
                selectedChannel
                  ? selectedChannel.platform === 'youtube'
                    ? 'Subscribers'
                    : 'Followers'
                  : 'Total Audience'
              }
              value={formatCompactNumber(totals.followers)}
              hint={`${formatExactNumber(totals.followers)} across ${selectedChannel ? 1 : channels.length} channel(s)`}
            />
            <StatTile
              label="Total Views"
              value={formatCompactNumber(totals.views)}
              hint={
                totals.views > 0 ? `${formatExactNumber(totals.views)} lifetime views` : 'Sync to refresh'
              }
            />
            <StatTile
              label="Published Media"
              value={formatCompactNumber(totals.media)}
              hint={`${queuePosts.length} queued · ${draftPosts.length} drafts`}
            />
          </div>

          {/* Mobile selected channel quick action bar */}
          {selectedChannel ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#E5E5E0] bg-white px-3 py-2 lg:hidden">
              <div className="flex min-w-0 items-center gap-2">
                <PlatformDot platform={selectedChannel.platform} size="sm" />
                <span className="truncate text-xs font-semibold text-[#111827]">
                  {selectedChannel.displayName}
                </span>
                <Badge tone={selectedChannel.clientId ? 'blue' : 'neutral'} className="text-[10px]">
                  {selectedChannel.clientId ? (selectedChannel.clientName ?? 'Client') : 'Avunor Studio'}
                </Badge>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleSyncChannel(selectedChannel)}
                  disabled={syncingChannelId === selectedChannel.id}
                >
                  <RefreshCw
                    className={cn(
                      'h-3.5 w-3.5',
                      syncingChannelId === selectedChannel.id && 'animate-spin',
                    )}
                  />
                  Sync
                </Button>
                {canPublish ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-[#DC2626] hover:bg-[#FEF2F2]"
                    onClick={() => setDisconnectTarget(selectedChannel)}
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Classic Buffer Workspace Tabs */}
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-[#E5E5E0]">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm',
                    isActive
                      ? 'border-[#18181B] text-[#111827]'
                      : 'border-transparent text-[#52525B] hover:text-[#111827]',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                  {typeof tab.count === 'number' ? (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                        isActive
                          ? 'bg-[#18181B] text-white'
                          : 'bg-[#ECECE6] text-[#52525B]',
                      )}
                    >
                      {tab.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Tab Contents */}
          {loading && channels.length === 0 && activeTab !== 'mcp' ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-24 animate-pulse rounded-[10px] border border-[#E5E5E0] bg-white"
                />
              ))}
            </div>
          ) : activeTab === 'queue' ? (
            queuePosts.length === 0 ? (
              <EmptyState
                title="Your queue is empty"
                description={
                  channels.length === 0
                    ? 'Connect a YouTube or Instagram channel first, then schedule your next video or Reel.'
                    : 'Schedule videos and Reels across multiple channels to keep your publishing calendar steady.'
                }
                action={
                  canPublish ? (
                    channels.length === 0 ? (
                      <Button onClick={() => setConnectOpen(true)}>
                        <Link2 className="h-4 w-4" />
                        Connect Channel
                      </Button>
                    ) : (
                      <Button onClick={openCreateComposer}>
                        <Plus className="h-4 w-4" />
                        New Video / Reel
                      </Button>
                    )
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-3">{queuePosts.map((post) => renderPostCard(post, 'queue'))}</div>
            )
          ) : activeTab === 'drafts' ? (
            draftPosts.length === 0 ? (
              <EmptyState
                title="No drafts yet"
                description="Save works in progress while you finalize titles, captions, or video exports."
                action={
                  canPublish && channels.length > 0 ? (
                    <Button onClick={openCreateComposer}>
                      <Plus className="h-4 w-4" />
                      Create Draft
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-3">{draftPosts.map((post) => renderPostCard(post, 'draft'))}</div>
            )
          ) : activeTab === 'sent' ? (
            sentPosts.length === 0 ? (
              <EmptyState
                title="No published posts yet"
                description="Once videos or Reels finish publishing, their live links and performance appear here."
              />
            ) : (
              <div className="space-y-3">{sentPosts.map((post) => renderPostCard(post, 'sent'))}</div>
            )
          ) : activeTab === 'calendar' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[#52525B]">
                  Scheduled and published content grouped by date.
                </p>
                <div className="inline-flex rounded-[7px] border border-[#E5E5E0] bg-white p-0.5">
                  {(
                    [
                      ['7d', '±7 days'],
                      ['30d', '±30 days'],
                      ['all', 'All'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setCalendarRange(value)}
                      className={cn(
                        'rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors',
                        calendarRange === value
                          ? 'bg-[#18181B] text-white'
                          : 'text-[#52525B] hover:text-[#111827]',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {calendarGroups.length === 0 ? (
                <EmptyState
                  title="Nothing on the calendar in this window"
                  description="Schedule a video or Reel to populate your upcoming content timeline."
                  action={
                    canPublish && channels.length > 0 ? (
                      <Button onClick={openCreateComposer}>
                        <Plus className="h-4 w-4" />
                        Schedule Video
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="space-y-4">
                  {calendarGroups.map((group) => (
                    <div key={group.dateKey} className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                        {group.heading}
                      </h3>
                      <div className="divide-y divide-[#F0F0EB] rounded-[10px] border border-[#E5E5E0] bg-white">
                        {group.items.map((item) => {
                          const refIso = item.scheduledFor ?? item.publishedAt ?? item.createdAt;
                          return (
                            <div
                              key={item.id}
                              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                <span className="w-16 shrink-0 text-xs font-medium text-[#52525B] tabular-nums">
                                  {formatTimeOnly(refIso)}
                                </span>
                                <PlatformDot platform={item.platform} size="md" />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium text-[#111827]">
                                    {item.title}
                                  </p>
                                  <p className="truncate text-xs text-[#71717A]">
                                    {item.channelName ?? labelize(item.platform)} ·{' '}
                                    {labelize(item.mediaType)}
                                  </p>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 pl-[4.75rem] sm:shrink-0 sm:pl-0">
                                <StatusPill status={item.status} />
                                {item.externalUrl ? (
                                  <a
                                    href={item.externalUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827]"
                                    aria-label="Open published link"
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  </a>
                                ) : canPublish && item.status === 'scheduled' ? (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => openEditComposer(item)}
                                  >
                                    Edit
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : activeTab === 'analytics' ? (
            channels.length === 0 ? (
              <EmptyState
                title="Connect a channel to inspect live views"
                description="Once connected, every YouTube video and Instagram Reel displays live views, reach, likes, and comments."
                action={
                  canPublish ? (
                    <Button onClick={() => setConnectOpen(true)}>
                      <Link2 className="h-4 w-4" />
                      Connect Channel
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div className="w-full sm:max-w-xs">
                    <Select
                      label="Inspect Channel"
                      value={analyticsChannelId}
                      onChange={(e) => setAnalyticsChannelId(e.target.value)}
                    >
                      {channels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {ch.platform === 'youtube' ? 'YouTube' : 'Instagram'} — {ch.displayName}
                          {ch.handle ? ` (${ch.handle})` : ''}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => analyticsChannelId && void loadAnalyticsVideos(analyticsChannelId)}
                    disabled={analyticsLoading || !analyticsChannelId}
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', analyticsLoading && 'animate-spin')} />
                    Sync Views
                  </Button>
                </div>

                {analyticsChannel ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <StatTile
                      label={analyticsChannel.platform === 'youtube' ? 'Subscribers' : 'Followers'}
                      value={formatCompactNumber(analyticsChannel.followersCount)}
                      hint={formatExactNumber(analyticsChannel.followersCount)}
                    />
                    <StatTile
                      label="Total Views"
                      value={formatCompactNumber(analyticsChannel.totalViewsCount)}
                      hint={
                        analyticsChannel.lastSyncedAt
                          ? `Synced ${formatDateTime(analyticsChannel.lastSyncedAt)}`
                          : undefined
                      }
                    />
                    <StatTile
                      label={analyticsChannel.platform === 'youtube' ? 'Videos' : 'Reels & Posts'}
                      value={formatExactNumber(analyticsChannel.mediaCount)}
                      hint={
                        analyticsChannel.clientId
                          ? (analyticsChannel.clientName ?? 'Client channel')
                          : 'Avunor Studio'
                      }
                    />
                  </div>
                ) : null}

                {analyticsError ? <ErrorBanner message={analyticsError} /> : null}

                {analyticsLoading ? (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <div
                        key={n}
                        className="h-64 animate-pulse rounded-[10px] border border-[#E5E5E0] bg-white"
                      />
                    ))}
                  </div>
                ) : analyticsPlatform === 'youtube' ? (
                  youtubeVideos.length === 0 ? (
                    <EmptyState
                      title="No YouTube videos found"
                      description="Videos uploaded to this channel will appear here with live view metrics."
                    />
                  ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {youtubeVideos.map((vid) => {
                        const dur = formatIsoDuration(vid.duration);
                        return (
                          <Card
                            key={vid.id}
                            padding={false}
                            className="flex flex-col overflow-hidden transition-colors hover:border-[#D4D4CE]"
                          >
                            <a
                              href={vid.url}
                              target="_blank"
                              rel="noreferrer"
                              className="relative block aspect-video bg-[#18181B]"
                            >
                              {vid.thumbnailUrl ? (
                                <img
                                  src={vid.thumbnailUrl}
                                  alt={vid.title}
                                  className="h-full w-full object-cover"
                                  loading="lazy"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-white/60">
                                  <Video className="h-8 w-8" />
                                </div>
                              )}
                              {dur ? (
                                <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                                  {dur}
                                </span>
                              ) : null}
                            </a>
                            <div className="flex flex-1 flex-col p-3.5">
                              <a
                                href={vid.url}
                                target="_blank"
                                rel="noreferrer"
                                className="line-clamp-2 text-sm font-semibold leading-snug text-[#111827] hover:underline"
                              >
                                {vid.title}
                              </a>
                              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#71717A]">
                                <span>{formatDate(vid.publishedAt)}</span>
                                <span className="capitalize">{vid.privacyStatus}</span>
                              </div>
                              <div className="mt-auto grid grid-cols-3 gap-2 border-t border-[#F0F0EB] pt-3 text-xs tabular-nums">
                                <div>
                                  <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                    Views
                                  </p>
                                  <p className="font-semibold text-[#111827]">
                                    {formatCompactNumber(vid.viewCount)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                    Likes
                                  </p>
                                  <p className="font-semibold text-[#111827]">
                                    {formatCompactNumber(vid.likeCount)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                    Comments
                                  </p>
                                  <p className="font-semibold text-[#111827]">
                                    {formatCompactNumber(vid.commentCount)}
                                  </p>
                                </div>
                              </div>
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  )
                ) : instagramMedia.length === 0 ? (
                  <EmptyState
                    title="No Instagram media found"
                    description="Reels and posts on this Business/Creator account will appear here with live insights."
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {instagramMedia.map((item) => (
                      <Card
                        key={item.id}
                        padding={false}
                        className="flex flex-col overflow-hidden transition-colors hover:border-[#D4D4CE]"
                      >
                        <a
                          href={item.permalink ?? undefined}
                          target="_blank"
                          rel="noreferrer"
                          className="relative block aspect-[4/5] bg-[#F4F4F1]"
                        >
                          {item.thumbnailUrl ? (
                            <img
                              src={item.thumbnailUrl}
                              alt={item.caption ?? 'Instagram media'}
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[#71717A]">
                              <Film className="h-8 w-8" />
                            </div>
                          )}
                          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.05em] text-white">
                            {item.mediaProductType === 'REELS' ? (
                              <PlayCircle className="h-3 w-3" />
                            ) : null}
                            {item.mediaProductType ?? item.mediaType}
                          </span>
                        </a>
                        <div className="flex flex-1 flex-col p-3.5">
                          <p className="line-clamp-2 text-xs leading-relaxed text-[#111827]">
                            {item.caption || 'Untitled post'}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#71717A]">
                            <span>{formatDate(item.timestamp)}</span>
                            {item.permalink ? (
                              <a
                                href={item.permalink}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-[#111827] hover:underline"
                              >
                                Open
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : null}
                          </div>
                          <div className="mt-auto grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[#F0F0EB] pt-3 text-xs tabular-nums sm:grid-cols-4">
                            <div>
                              <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                Views
                              </p>
                              <p className="font-semibold text-[#111827]">
                                {formatCompactNumber(item.viewCount)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                Reach
                              </p>
                              <p className="font-semibold text-[#111827]">
                                {formatCompactNumber(item.reachCount)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                Likes
                              </p>
                              <p className="font-semibold text-[#111827]">
                                {formatCompactNumber(item.likeCount)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-[0.05em] text-[#71717A]">
                                Comments
                              </p>
                              <p className="font-semibold text-[#111827]">
                                {formatCompactNumber(item.commentCount)}
                              </p>
                            </div>
                          </div>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </div>
            )
          ) : (
            /* MCP Server Tab */
            <div className="space-y-4">
              <Card>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="studio-heading text-base font-semibold text-[#111827]">
                        Streamable HTTP MCP Server
                      </h2>
                      <StatusPill
                        status={config.mcpConfigured ? 'active' : 'pending'}
                        label={config.mcpConfigured ? 'Token Configured' : 'Needs MCP_API_TOKEN'}
                      />
                    </div>
                    <p className="mt-1 text-sm text-[#52525B]">
                      Connect Antigravity, Cursor, Claude Desktop, or Gemini CLI to list channels, read live views, upload videos, publish Reels, and inspect tasks.
                    </p>
                  </div>
                  <ShieldCheck className="hidden h-5 w-5 shrink-0 text-[#52525B] sm:block" />
                </div>

                <div className="mt-4">
                  <p className="mb-1 text-[11px] font-medium uppercase tracking-[0.06em] text-[#52525B]">
                    Endpoint URL
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <code className="block min-w-0 flex-1 overflow-x-auto rounded-[7px] border border-[#E5E5E0] bg-[#F7F7F5] px-3 py-2 font-mono text-xs text-[#111827]">
                      {mcpEndpointDisplay}
                    </code>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleCopyText(mcpEndpointDisplay, 'endpoint')}
                      className="shrink-0"
                    >
                      {copiedKey === 'endpoint' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#059669]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy URL
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                <div className="mt-4">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#52525B]">
                      MCP Client Config JSON
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleCopyText(mcpConfigJson, 'config')}
                    >
                      {copiedKey === 'config' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#059669]" />
                          Copied JSON
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy MCP Config JSON
                        </>
                      )}
                    </Button>
                  </div>
                  <pre className="overflow-x-auto rounded-[8px] border border-[#E5E5E0] bg-[#18181B] p-3.5 font-mono text-xs leading-relaxed text-[#F4F4F5]">
                    <code>{mcpConfigJson}</code>
                  </pre>
                  {!config.mcpConfigured ? (
                    <p className="mt-2 text-xs text-[#92400E]">
                      Set <code className="rounded bg-[#FFFBEB] px-1 py-0.5 font-mono">MCP_API_TOKEN</code> in your server environment variables and replace{' '}
                      <code className="rounded bg-[#FFFBEB] px-1 py-0.5 font-mono">&lt;YOUR_MCP_API_TOKEN&gt;</code>{' '}
                      with that secret.
                    </p>
                  ) : null}
                </div>
              </Card>

              <Card padding={false}>
                <div className="border-b border-[#E5E5E0] px-4 py-3 sm:px-5">
                  <h3 className="studio-heading text-sm font-semibold text-[#111827]">
                    Exposed MCP Tools ({MCP_TOOL_DOCS.length})
                  </h3>
                  <p className="mt-0.5 text-xs text-[#52525B]">
                    Authenticated via <code className="font-mono">Authorization: Bearer &lt;MCP_API_TOKEN&gt;</code>.
                  </p>
                </div>
                <div className="divide-y divide-[#F0F0EB]">
                  {MCP_TOOL_DOCS.map((tool) => (
                    <div
                      key={tool.name}
                      className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="font-mono text-xs font-semibold text-[#111827]">
                            {tool.name}
                          </code>
                          <Badge tone={tool.scope === 'Publish' ? 'amber' : 'emerald'}>
                            {tool.scope}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-[#52525B]">
                          {tool.description}
                        </p>
                        <p className="mt-1 font-mono text-[11px] text-[#71717A] break-words">
                          Args: {tool.args}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}
        </section>
      </div>

      {/* Connect Channel Modal */}
      <Modal
        open={connectOpen}
        onClose={() => {
          if (!connectingPlatform) setConnectOpen(false);
        }}
        title="Connect a Social Channel"
        description="Authorize a YouTube channel or Instagram Business/Creator account via OAuth."
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <Select
            label="Assign to Client (Optional)"
            value={connectClientId}
            onChange={(e) => setConnectClientId(e.target.value)}
            hint="You can keep studio channels under Avunor Studio or link client accounts."
          >
            <option value="">Avunor Studio (Own Channel)</option>
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
                {client.companyName ? ` · ${client.companyName}` : ''}
              </option>
            ))}
          </Select>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => void handleConnectPlatform('youtube')}
              disabled={!config.youtubeConfigured || connectingPlatform !== null}
              className="flex w-full items-center justify-between gap-3 rounded-[10px] border border-[#E5E5E0] bg-white p-3.5 text-left transition-colors hover:border-[#18181B] hover:bg-[#FAFAF8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3">
                <PlatformDot platform="youtube" size="md" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#111827]">YouTube Channel</p>
                  <p className="text-xs text-[#52525B]">
                    Videos, Shorts, resumable uploads & live view counts
                  </p>
                </div>
              </div>
              <span className="shrink-0 text-xs font-medium text-[#111827]">
                {connectingPlatform === 'youtube' ? 'Redirecting…' : 'Connect'}
              </span>
            </button>
            {!config.youtubeConfigured ? (
              <p className="rounded-[7px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                YouTube OAuth is not configured. Set{' '}
                <code className="font-mono">YOUTUBE_OAUTH_CLIENT_ID</code> (or{' '}
                <code className="font-mono">GOOGLE_OAUTH_CLIENT_ID</code>), secret, and{' '}
                <code className="font-mono">OAUTH_ENCRYPTION_KEY</code>.
              </p>
            ) : null}

            <button
              type="button"
              onClick={() => void handleConnectPlatform('instagram')}
              disabled={!config.instagramConfigured || connectingPlatform !== null}
              className="flex w-full items-center justify-between gap-3 rounded-[10px] border border-[#E5E5E0] bg-white p-3.5 text-left transition-colors hover:border-[#18181B] hover:bg-[#FAFAF8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3">
                <PlatformDot platform="instagram" size="md" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#111827]">Instagram Account</p>
                  <p className="text-xs text-[#52525B]">
                    Business/Creator Reels publishing, views & reach insights
                  </p>
                </div>
              </div>
              <span className="shrink-0 text-xs font-medium text-[#111827]">
                {connectingPlatform === 'instagram' ? 'Redirecting…' : 'Connect'}
              </span>
            </button>
            {!config.instagramConfigured ? (
              <p className="rounded-[7px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                Instagram OAuth is not configured. Set{' '}
                <code className="font-mono">META_APP_ID</code>,{' '}
                <code className="font-mono">META_APP_SECRET</code>, and{' '}
                <code className="font-mono">OAUTH_ENCRYPTION_KEY</code>.
              </p>
            ) : null}
          </div>
        </div>
      </Modal>

      {/* Buffer-Style Pending Channel Picker Modal */}
      <Modal
        open={pickerOpen}
        onClose={() => {
          if (!pickerSaving) setPickerOpen(false);
        }}
        title={
          pickerPlatform
            ? `Select ${pickerPlatform === 'youtube' ? 'YouTube' : 'Instagram'} Channels`
            : 'Select Channels to Connect'
        }
        description="Choose which discovered accounts to add to Avunor Ops."
        maxWidth="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPickerOpen(false)} disabled={pickerSaving}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleConfirmPendingChannels()}
              disabled={pickerSaving || pickerLoading || pickerSelectedIds.length === 0}
            >
              {pickerSaving
                ? 'Connecting…'
                : `Connect ${pickerSelectedIds.length} Channel${pickerSelectedIds.length === 1 ? '' : 's'}`}
            </Button>
          </>
        }
      >
        {pickerLoading ? (
          <div className="space-y-2.5 py-4">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-16 animate-pulse rounded-[8px] bg-[#F4F4F1]" />
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <Select
              label="Assign Selected Channels to Client"
              value={pickerClientId}
              onChange={(e) => setPickerClientId(e.target.value)}
            >
              <option value="">Avunor Studio (Own Channel)</option>
              {clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                  {client.companyName ? ` · ${client.companyName}` : ''}
                </option>
              ))}
            </Select>

            <div className="space-y-2">
              {pickerChannels.map((ch) => {
                const checked = pickerSelectedIds.includes(ch.externalAccountId);
                return (
                  <label
                    key={ch.externalAccountId}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-[10px] border p-3 transition-colors',
                      checked
                        ? 'border-[#18181B] bg-[#FAFAF8]'
                        : 'border-[#E5E5E0] bg-white hover:border-[#D4D4CE]',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setPickerSelectedIds((prev) =>
                          prev.includes(ch.externalAccountId)
                            ? prev.filter((id) => id !== ch.externalAccountId)
                            : [...prev, ch.externalAccountId],
                        );
                      }}
                      className="h-4 w-4 accent-[#18181B]"
                    />
                    <ChannelAvatar
                      displayName={ch.displayName}
                      avatarUrl={ch.avatarUrl}
                      platform={ch.platform}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-semibold text-[#111827]">
                          {ch.displayName}
                        </p>
                        {ch.alreadyConnected ? <Badge tone="emerald">Already connected</Badge> : null}
                      </div>
                      <p className="truncate text-xs text-[#71717A] tabular-nums">
                        {ch.handle ? `${ch.handle} · ` : ''}
                        {formatCompactNumber(ch.followersCount)}{' '}
                        {ch.platform === 'youtube' ? 'subscribers' : 'followers'}
                        {ch.totalViewsCount > 0
                          ? ` · ${formatCompactNumber(ch.totalViewsCount)} views`
                          : ''}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </Modal>

      {/* Unified Multi-Channel Video / Reel Composer Modal */}
      <Modal
        open={composerOpen}
        onClose={() => {
          if (!composerSaving && !blobUploading) setComposerOpen(false);
        }}
        title={editingPost ? 'Edit Scheduled Post / Draft' : 'New Video / Reel'}
        description={
          editingPost
            ? 'Update copy, media link, metadata, or schedule.'
            : 'Compose once and publish or schedule across YouTube and Instagram channels.'
        }
        maxWidth="max-w-2xl"
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setComposerOpen(false)}
              disabled={composerSaving || blobUploading}
            >
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={() => void handleSubmitComposer('draft')}
              disabled={composerSaving || blobUploading}
            >
              Save as Draft
            </Button>
            <Button
              variant="secondary"
              onClick={() => void handleSubmitComposer('schedule')}
              disabled={composerSaving || blobUploading}
            >
              <Clock className="h-3.5 w-3.5" />
              Schedule
            </Button>
            <Button
              onClick={() => void handleSubmitComposer('publish_now')}
              disabled={composerSaving || blobUploading}
            >
              <Send className="h-3.5 w-3.5" />
              {composerSaving ? 'Publishing…' : 'Publish Now'}
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          {composerError ? (
            <ErrorBanner message={composerError} onDismiss={() => setComposerError(null)} />
          ) : null}

          {/* Target Channels Multi-Select */}
          <div>
            <p className="mb-2 text-xs font-medium text-[#27272A]">
              Target Channels <span className="text-[#DC2626]">*</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {channels.map((ch) => {
                const checked = composer.channelIds.includes(ch.id);
                const disabled = Boolean(editingPost);
                return (
                  <label
                    key={ch.id}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors',
                      checked
                        ? 'border-[#18181B] bg-[#18181B] text-white'
                        : 'border-[#E5E5E0] bg-white text-[#111827] hover:border-[#D4D4CE]',
                      disabled ? 'cursor-not-allowed opacity-75' : 'cursor-pointer',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => {
                        setComposer((prev) => {
                          const nextIds = prev.channelIds.includes(ch.id)
                            ? prev.channelIds.filter((id) => id !== ch.id)
                            : [...prev.channelIds, ch.id];
                          const onlyOne = nextIds.length === 1 ? channelById.get(nextIds[0]!) : undefined;
                          return {
                            ...prev,
                            channelIds: nextIds,
                            mediaType:
                              onlyOne?.platform === 'instagram' && prev.mediaType === 'video'
                                ? 'reel'
                                : prev.mediaType,
                          };
                        });
                      }}
                      className="sr-only"
                    />
                    <PlatformDot platform={ch.platform} size="sm" />
                    <span className="max-w-[140px] truncate">{ch.displayName}</span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px]',
                        checked ? 'bg-white/15 text-white/90' : 'bg-[#F4F4F1] text-[#52525B]',
                      )}
                    >
                      {ch.clientId ? (ch.clientName ?? 'Client') : 'Studio'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Video Source Selector (3 seamless options to beat Vercel's 4.5 MB limit) */}
          <div className="rounded-[10px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5">
            <p className="mb-2 text-xs font-medium text-[#27272A]">Video Source</p>
            <div className="mb-3 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => {
                  setComposer((prev) => ({ ...prev, sourceMode: 'blob' }));
                  setComposerError(null);
                }}
                className={cn(
                  'rounded-[7px] border px-2.5 py-2 text-left text-xs transition-colors',
                  composer.sourceMode === 'blob'
                    ? 'border-[#18181B] bg-white font-semibold text-[#111827]'
                    : 'border-[#E5E5E0] bg-transparent text-[#52525B] hover:bg-white/60',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <UploadCloud className="h-3.5 w-3.5" />
                  Media Staging
                </div>
                <p className="mt-0.5 text-[10px] font-normal text-[#71717A]">
                  Direct upload (up to 500 MB)
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setComposer((prev) => ({ ...prev, sourceMode: 'youtube_direct' }));
                  setComposerError(null);
                }}
                disabled={!canUseDirectYouTubeUpload}
                className={cn(
                  'rounded-[7px] border px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                  composer.sourceMode === 'youtube_direct'
                    ? 'border-[#18181B] bg-white font-semibold text-[#111827]'
                    : 'border-[#E5E5E0] bg-transparent text-[#52525B] hover:bg-white/60',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <Video className="h-3.5 w-3.5" />
                  YouTube Direct
                </div>
                <p className="mt-0.5 text-[10px] font-normal text-[#71717A]">
                  Resumable (100 MB–2 GB)
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setComposer((prev) => ({ ...prev, sourceMode: 'url' }));
                  setComposerError(null);
                }}
                className={cn(
                  'rounded-[7px] border px-2.5 py-2 text-left text-xs transition-colors',
                  composer.sourceMode === 'url'
                    ? 'border-[#18181B] bg-white font-semibold text-[#111827]'
                    : 'border-[#E5E5E0] bg-transparent text-[#52525B] hover:bg-white/60',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <Link2 className="h-3.5 w-3.5" />
                  HTTPS Video URL
                </div>
                <p className="mt-0.5 text-[10px] font-normal text-[#71717A]">
                  Paste public MP4 link
                </p>
              </button>
            </div>

            {composer.sourceMode === 'blob' ? (
              <div className="space-y-2.5">
                {!config.mediaUploadConfigured ? (
                  <p className="rounded-[7px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                    Direct Vercel Blob staging is not configured yet (<code className="font-mono">MEDIA_BLOB_READ_WRITE_TOKEN</code> missing). Use <strong>YouTube Direct</strong> (single YouTube channel) or paste an <strong>HTTPS Video URL</strong>.
                  </p>
                ) : (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="video/mp4,video/quicktime,video/webm"
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void handleBlobFileSelected(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={blobUploading || composerSaving}
                      className="flex w-full flex-col items-center justify-center rounded-[8px] border border-dashed border-[#D4D4CE] bg-white px-4 py-5 text-center transition-colors hover:border-[#18181B] disabled:opacity-60"
                    >
                      <UploadCloud className="h-6 w-6 text-[#52525B]" />
                      <p className="mt-1.5 text-xs font-medium text-[#111827]">
                        {selectedFile ? selectedFile.name : 'Choose MP4, MOV, or WEBM file'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#71717A]">
                        Streams directly from your browser to Vercel Blob (up to 500 MB)
                      </p>
                    </button>
                  </>
                )}

                {uploadProgress !== null ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#52525B] tabular-nums">
                      <span className="truncate">{uploadStatusLabel ?? 'Uploading…'}</span>
                      <span className="font-semibold text-[#111827]">{uploadProgress}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#E5E5E0]">
                      <div
                        className="h-full rounded-full bg-[#18181B] transition-all"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  </div>
                ) : null}

                {composer.mediaUrl ? (
                  <Input
                    label="Staged Media URL"
                    value={composer.mediaUrl}
                    onChange={(e) => setComposer((prev) => ({ ...prev, mediaUrl: e.target.value }))}
                    placeholder="https://..."
                  />
                ) : null}
              </div>
            ) : composer.sourceMode === 'youtube_direct' ? (
              <div className="space-y-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                      setSelectedFile(file);
                      setComposerError(null);
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={composerSaving}
                  className="flex w-full flex-col items-center justify-center rounded-[8px] border border-dashed border-[#D4D4CE] bg-white px-4 py-5 text-center transition-colors hover:border-[#18181B] disabled:opacity-60"
                >
                  <Video className="h-6 w-6 text-[#DC2626]" />
                  <p className="mt-1.5 text-xs font-medium text-[#111827]">
                    {selectedFile
                      ? `${selectedFile.name} (${formatFileSize(selectedFile.size)})`
                      : 'Select local video file (100 MB – 2 GB supported)'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#71717A]">
                    Bypasses Vercel 4.5 MB limits — streams directly to YouTube when you click Publish Now.
                  </p>
                </button>
                {uploadProgress !== null ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#52525B] tabular-nums">
                      <span className="truncate">{uploadStatusLabel ?? 'Uploading…'}</span>
                      <span className="font-semibold text-[#111827]">{uploadProgress}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#E5E5E0]">
                      <div
                        className="h-full rounded-full bg-[#DC2626] transition-all"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <Input
                label="Public HTTPS Video URL"
                type="url"
                value={composer.mediaUrl}
                onChange={(e) => setComposer((prev) => ({ ...prev, mediaUrl: e.target.value }))}
                placeholder="https://cdn.example.com/reel.mp4"
                hint="Direct HTTPS link to an MP4/MOV/WEBM file accessible by YouTube and Instagram servers."
              />
            )}
          </div>

          {/* Post Details */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Input
                label="Title"
                required
                maxLength={200}
                value={composer.title}
                onChange={(e) => setComposer((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="e.g. Behind the Scenes: Brand Launch Film"
              />
            </div>

            <div className="sm:col-span-2">
              <Textarea
                label="Caption / Description"
                rows={4}
                value={composer.caption}
                onChange={(e) => setComposer((prev) => ({ ...prev, caption: e.target.value }))}
                placeholder="Write your YouTube description or Instagram Reel caption…"
              />
            </div>

            <Select
              label="Media Type"
              value={composer.mediaType}
              onChange={(e) =>
                setComposer((prev) => ({
                  ...prev,
                  mediaType: e.target.value as SocialMediaType,
                }))
              }
            >
              <option value="video">Video</option>
              <option value="short">YouTube Short</option>
              <option value="reel">Instagram Reel</option>
            </Select>

            <Input
              label="Schedule Date & Time"
              type="datetime-local"
              value={composer.scheduledForLocal}
              onChange={(e) =>
                setComposer((prev) => ({ ...prev, scheduledForLocal: e.target.value }))
              }
              hint="Used when clicking Schedule."
            />

            {composerHasYouTube || composerSelectedChannels.length === 0 ? (
              <>
                <Input
                  label="YouTube Tags"
                  value={composer.tagsInput}
                  onChange={(e) =>
                    setComposer((prev) => ({ ...prev, tagsInput: e.target.value }))
                  }
                  placeholder="avunor, branding, launch"
                  hint="Comma-separated."
                />
                <Select
                  label="YouTube Privacy"
                  value={composer.privacyStatus}
                  onChange={(e) =>
                    setComposer((prev) => ({
                      ...prev,
                      privacyStatus: e.target.value as YouTubePrivacyStatus,
                    }))
                  }
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </Select>
              </>
            ) : null}

            <Select
              label="Link Project (Optional)"
              value={composer.projectId}
              onChange={(e) => setComposer((prev) => ({ ...prev, projectId: e.target.value }))}
            >
              <option value="">No project linked</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                  {project.clientName ? ` — ${project.clientName}` : ''}
                </option>
              ))}
            </Select>

            {composerHasInstagram ? (
              <div className="flex items-end pb-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#111827]">
                  <input
                    type="checkbox"
                    checked={composer.shareToFeed}
                    onChange={(e) =>
                      setComposer((prev) => ({ ...prev, shareToFeed: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#18181B]"
                  />
                  Share Reel to main Instagram feed
                </label>
              </div>
            ) : null}
          </div>
        </div>
      </Modal>

      {/* Disconnect Channel Confirm Modal */}
      <Modal
        open={Boolean(disconnectTarget)}
        onClose={() => {
          if (!disconnecting) setDisconnectTarget(null);
        }}
        title="Disconnect channel?"
        description={
          disconnectTarget
            ? `Remove ${disconnectTarget.displayName} (${disconnectTarget.platform}) from Avunor Ops.`
            : undefined
        }
        maxWidth="max-w-sm"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDisconnectTarget(null)}
              disabled={disconnecting}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => void handleDisconnectChannel()}
              disabled={disconnecting}
            >
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#52525B]">
          Stored OAuth tokens for this channel will be removed. You can reconnect it anytime.
        </p>
      </Modal>

      {/* Delete Post Confirm Modal */}
      <Modal
        open={Boolean(deletePostTarget)}
        onClose={() => {
          if (!deletingPost) setDeletePostTarget(null);
        }}
        title="Delete post?"
        description={deletePostTarget ? deletePostTarget.title : undefined}
        maxWidth="max-w-sm"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDeletePostTarget(null)}
              disabled={deletingPost}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => void handleDeletePost()}
              disabled={deletingPost}
            >
              {deletingPost ? 'Deleting…' : 'Delete Post'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#52525B]">
          This removes the record from Avunor Ops. Published videos already live on YouTube or Instagram are not deleted.
        </p>
      </Modal>
    </div>
  );
}

import type {
  OutreachChannel,
  OutreachSegment,
  OutreachSkillDTO,
  OutreachSkillStep,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { outreachSkills } from '../db/schema.js';

export interface DefaultOutreachSkillSeed {
  slug: string;
  name: string;
  segment: OutreachSegment;
  channel: OutreachChannel;
  description: string;
  systemPrompt: string;
  sequenceSteps: OutreachSkillStep[];
  portfolioLinks: string[];
  isSystem: boolean;
  isActive: boolean;
}

export const DEFAULT_OUTREACH_SKILLS: readonly DefaultOutreachSkillSeed[] = [
  {
    slug: 'local-business-website-teardown',
    name: 'Local Business Website & Maps Teardown',
    segment: 'local_business',
    channel: 'multi',
    description:
      'High-conversion teardown playbook for clinics, restaurants, gyms, salons, real estate agencies, and boutiques. Combines a 3-step email sequence with an Instagram DM opener and a post-opt-in WhatsApp follow-up script.',
    systemPrompt: `You are writing outreach for Avunor Studio, a boutique web design, branding, and growth studio.
Target audience: Local business owners (clinics, restaurants, gyms, salons, real estate brokers, boutiques).

Voice & rules:
- Write like a sharp, helpful local studio founder — warm, direct, zero corporate jargon, zero spammy hype.
- Never open with "I hope this email finds you well" or "My name is...". Lead immediately with a specific observation from the website or Google Maps audit (e.g. slow mobile load, missing booking/WhatsApp button, weak hero CTA, no local schema, missing SSL, or no website at all).
- Quantify impact simply: missed calls, bounce on mobile, walk-ins lost to nearby competitors with faster booking pages.
- Keep email bodies under 110 words, formatted in short 1-2 line paragraphs for mobile reading.
- Always end with a low-friction yes/no CTA (e.g. "Want me to send a quick 60-second Loom / 3-bullet mockup idea?" — never demand a 30-minute call on touch 1).
- Never invent fake stats, fake reviews, or claims not present in the lead's audit summary.
- Do not include prices in step 1 unless specifically asked.`,
    sequenceSteps: [
      {
        stepNumber: 1,
        dayOffset: 0,
        channel: 'email',
        goal: 'Lead with 1-2 concrete findings from the website/Maps audit and offer a quick visual teardown.',
        subjectHint: 'quick idea for {{companyName}}',
        instructions:
          'Open directly with the business name and 1-2 specific, verifiable gaps from auditSummary (or note they have no live site yet). Tie it to lost local bookings/walk-ins. Offer to share a 60-second Loom or 3-bullet redesign preview with zero pressure.',
      },
      {
        stepNumber: 2,
        dayOffset: 3,
        channel: 'email',
        goal: 'Follow up with a concrete before/after conversion win relevant to their niche.',
        subjectHint: 'Re: quick idea for {{companyName}}',
        instructions:
          'Short 60-80 word nudge. Mention one practical quick win tailored to their category (e.g., sticky WhatsApp/booking bar on mobile, menu/service highlights, Google Maps trust strip). Ask if they are open to seeing a quick concept.',
      },
      {
        stepNumber: 3,
        dayOffset: 7,
        channel: 'email',
        goal: 'Polite breakup email leaving the door open.',
        subjectHint: 'closing the loop — {{companyName}}',
        instructions:
          'Under 55 words. Acknowledge they are busy running the business. Note you will not clutter their inbox again, but invite them to reply "teardown" anytime they want the free mobile audit checklist.',
      },
      {
        stepNumber: 4,
        dayOffset: 1,
        channel: 'instagram_dm',
        goal: 'Warm, non-salesy Instagram DM referencing their brand and visual presence.',
        instructions:
          'Keep under 45 words, conversational, zero links on touch 1. Compliment one real detail of their business vibe/category, mention spotting a quick mobile booking/website improvement, and ask if it is okay to send it over.',
      },
      {
        stepNumber: 5,
        dayOffset: 4,
        channel: 'whatsapp_script',
        goal: 'Post-opt-in WhatsApp message script for leads who asked for more info or replied positively.',
        instructions:
          'ONLY for leads who opted in or replied. Friendly, crisp 3-4 line WhatsApp message summarizing the top 2 fixes, suggesting a quick 10-minute voice/call slot, and offering to share the rough scope + INR quote right on WhatsApp.',
      },
    ],
    portfolioLinks: [],
    isSystem: true,
    isActive: true,
  },
  {
    slug: 'global-saas-conversion-audit',
    name: 'Global SaaS & Startup Conversion Audit',
    segment: 'global_saas',
    channel: 'multi',
    description:
      'Founder-to-founder USD outbound sequence for SaaS, AI tools, and funded startups. Focuses on landing page positioning, signup conversion friction, speed, and design credibility across 3 emails + 1 LinkedIn DM.',
    systemPrompt: `You are writing founder-to-founder outreach on behalf of Avunor Studio to global SaaS / startup founders and Heads of Growth.

Voice & rules:
- Peer-level, concise, analytical, design-literate. No flattery, no exclamation-mark spam, no agency clichés ("we're a full-service agency", "skyrocket your ROI").
- Reference concrete signals from the lead's site audit: hero clarity, CTA hierarchy, missing OG/meta hygiene, page speed/load time, mobile viewport issues, trust/schema signals.
- Frame everything around activation, demo-booking conversion, trust with enterprise/paid buyers, and shipping velocity (design + build handled end-to-end).
- Keep emails under 100 words, plain-text style (no heavy formatting, no bullet walls, max 1 link only in step 2 if helpful).
- Think in USD commercial context (never mention INR/local Indian pricing references unless the lead is India-based).
- End with a frictionless question inviting a reply.`,
    sequenceSteps: [
      {
        stepNumber: 1,
        dayOffset: 0,
        channel: 'email',
        goal: 'Sharp teardown observation tied to signup/demo conversion.',
        subjectHint: '{{companyName}} hero + conversion note',
        instructions:
          'Lead with one crisp observation from their website audit (CTA friction, load latency, positioning clarity, or mobile polish). Explain briefly why a sharper above-the-fold flow lifts trial/demo intent. Offer a 2-minute annotated Figma/Loom teardown.',
      },
      {
        stepNumber: 2,
        dayOffset: 3,
        channel: 'email',
        goal: 'Offer a fast sprint angle (hero + pricing/demo page redesign) with clear outcome.',
        subjectHint: 'Re: {{companyName}} hero + conversion note',
        instructions:
          'Under 85 words. Contrast slow multi-month agency retainers with a focused 10-day conversion redesign sprint (copy polish, UI system, fast ship). Ask whether refreshing the marketing site is on their Q roadmap.',
      },
      {
        stepNumber: 3,
        dayOffset: 7,
        channel: 'email',
        goal: 'Respectful close-the-loop note keeping Avunor top-of-mind for their next launch.',
        subjectHint: 'should I park this?',
        instructions:
          'Under 50 words. Assume timing is not right with product priorities. Tell them to ping back before their next pricing update, launch, or fundraise if they want a conversion-focused refresh.',
      },
      {
        stepNumber: 4,
        dayOffset: 2,
        channel: 'linkedin_dm',
        goal: 'Concise LinkedIn DM opener matching the email angle without repeating it verbatim.',
        instructions:
          'Under 55 words. No pitch deck, no calendar link. Reference their product/category, share one micro-observation about their landing page experience, and ask if they want a quick visual note.',
      },
    ],
    portfolioLinks: [],
    isSystem: true,
    isActive: true,
  },
  {
    slug: 'global-founder-authority-redesign',
    name: 'Global Businessmen & SME Authority Redesign',
    segment: 'global_founder',
    channel: 'multi',
    description:
      'Executive positioning playbook for global founders, consultants, and established SMEs. Pairs a high-trust website refresh with creative/Reels content positioning across 3 emails, a LinkedIn DM, and an Instagram DM.',
    systemPrompt: `You are writing executive-grade outreach for Avunor Studio targeting global founders, business owners, and established SMEs whose offline reputation outpaces their online presence.

Voice & rules:
- Calm, respectful, sharp, understated authority. Think boutique creative partner advising a busy CEO.
- Highlight the "trust gap": when high-value prospects Google them or check Instagram/LinkedIn, an outdated site or inconsistent visual content quietly costs high-ticket deals.
- Combine two complementary levers where relevant: (1) an authoritative, fast modern website engineered to capture inquiries, and (2) crisp creative assets / short-form video (Reels/LinkedIn clips) that build founder trust.
- Keep emails concise (under 110 words), clean sentences, zero buzzwords or gimmicky subject lines.
- Use USD framing for international prospects unless the lead country is India.
- CTA should be easy to say yes to: e.g., sending a tailored 3-point positioning brief or hopping on a brief 15-minute intro.`,
    sequenceSteps: [
      {
        stepNumber: 1,
        dayOffset: 0,
        channel: 'email',
        goal: 'Surface the gap between their real-world reputation and current web/digital presence.',
        subjectHint: '{{companyName}} digital presence note',
        instructions:
          'Reference their company/role and 1-2 audit findings (outdated layout/CTA, weak mobile speed, missing metadata/trust markers). Frame how upgrading both the site and visual storytelling makes high-ticket buyers convert faster. Offer a short tailored brief.',
      },
      {
        stepNumber: 2,
        dayOffset: 4,
        channel: 'email',
        goal: 'Pitch the combined Web + Authority Content (Reels/LinkedIn) advantage.',
        subjectHint: 'Re: {{companyName}} digital presence note',
        instructions:
          'Under 95 words. Explain why most SMEs split web design and short-form video across separate vendors and lose visual consistency. Outline how Avunor pairs a flagship website with executive-ready Reels/creative so prospects recognize their caliber immediately.',
      },
      {
        stepNumber: 3,
        dayOffset: 8,
        channel: 'email',
        goal: 'Clean executive close with low-friction re-entry.',
        subjectHint: 'one last note on {{companyName}}',
        instructions:
          'Under 55 words. Respect their calendar. Note you are stepping back, and invite a quick reply if a brand/web refresh lands on the agenda next quarter.',
      },
      {
        stepNumber: 4,
        dayOffset: 2,
        channel: 'linkedin_dm',
        goal: 'Executive LinkedIn note opening a peer-level conversation.',
        instructions:
          'Under 55 words. Acknowledge what their company has built, note one sharp opportunity to elevate their online authority, and ask if it makes sense to share a quick 3-bullet breakdown.',
      },
      {
        stepNumber: 5,
        dayOffset: 5,
        channel: 'instagram_dm',
        goal: 'Light Instagram DM highlighting creative/Reels + web cohesion.',
        instructions:
          'Under 45 words, conversational and respectful. Mention how pairing crisp Reels/visual storytelling with a sharper landing page turns profile visitors into booked inquiries. Ask if they would like a quick idea list.',
      },
    ],
    portfolioLinks: [],
    isSystem: true,
    isActive: true,
  },
  {
    slug: 'reply-to-quote-closer',
    name: 'Reply Classifier & Quote Closer',
    segment: 'custom',
    channel: 'email',
    description:
      'Classifies inbound prospect replies into interested, pricing, objection, later, or unsubscribe — then drafts a concise human reply and recommends matching INR or USD quote line items for Avunor Studio.',
    systemPrompt: `You are Avunor Studio's reply triage and deal-closing assistant.
Given a lead's profile, segment, country, audit summary, and their latest reply text:

1. Classify intent strictly as one of:
   - interested (wants teardown, call, mockup, or next steps)
   - pricing (asks cost, packages, timeline, or budget)
   - objection (already has a vendor/site, skeptical, wants proof, or says too expensive)
   - later (bad timing, busy right now, follow up next month/quarter)
   - unsubscribe (explicitly asks to stop emailing, opt out, or expresses hostility)

2. Draft a crisp, human reply matching the intent:
   - interested: celebrate lightly, confirm the next step (Loom/mockup or 2 proposed time windows for a 15-min call), keep under 90 words.
   - pricing: give a transparent starting range anchored to their segment/country (INR for India local businesses; USD for global SaaS/founders), clarify scope drivers, and offer to send a formal quote/proposal.
   - objection: validate without being defensive, address the exact concern concisely with zero pressure, and leave an easy low-friction check (e.g., side-by-side audit note).
   - later: thank them warmly, confirm you will check back at the timeframe they mentioned (or in ~6 weeks), zero pushiness.
   - unsubscribe: polite 1-2 line confirmation that they have been removed immediately and will not receive further outreach.

3. Recommend 2-4 concrete quote line items (matching INR or USD based on country/segment) ready to convert into an Avunor Studio quote when intent is interested or pricing.`,
    sequenceSteps: [
      {
        stepNumber: 1,
        dayOffset: 0,
        channel: 'email',
        goal: 'Classify inbound reply intent and draft the ideal next-step response with quote line items.',
        subjectHint: 'Re: {{companyName}}',
        instructions:
          'Analyze the latest reply text in context of the lead segment and audit summary. Return intent classification (interested | pricing | objection | later | unsubscribe), a crisp human reply under 100 words, and suggested INR/USD quote line items if commercially relevant.',
      },
    ],
    portfolioLinks: [],
    isSystem: true,
    isActive: true,
  },
];

function isOutreachSegment(value: string): value is OutreachSegment {
  return (
    value === 'local_business' ||
    value === 'global_saas' ||
    value === 'global_founder' ||
    value === 'custom'
  );
}

function isOutreachChannel(value: string): value is OutreachChannel {
  return (
    value === 'email' ||
    value === 'instagram_dm' ||
    value === 'linkedin_dm' ||
    value === 'whatsapp_script' ||
    value === 'multi'
  );
}

export function mapOutreachSkillRow(row: typeof outreachSkills.$inferSelect): OutreachSkillDTO {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    segment: isOutreachSegment(row.segment) ? row.segment : 'custom',
    channel: isOutreachChannel(row.channel) ? row.channel : 'multi',
    description: row.description,
    systemPrompt: row.systemPrompt,
    sequenceSteps: Array.isArray(row.sequenceStepsJson) ? row.sequenceStepsJson : [],
    portfolioLinks: Array.isArray(row.portfolioLinksJson) ? row.portfolioLinksJson : [],
    isSystem: row.isSystem,
    isActive: row.isActive,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensureDefaultOutreachSkills(db: Database): Promise<void> {
  await db
    .insert(outreachSkills)
    .values(
      DEFAULT_OUTREACH_SKILLS.map((skill) => ({
        slug: skill.slug,
        name: skill.name,
        segment: skill.segment,
        channel: skill.channel,
        description: skill.description,
        systemPrompt: skill.systemPrompt,
        sequenceStepsJson: skill.sequenceSteps,
        portfolioLinksJson: skill.portfolioLinks,
        isSystem: skill.isSystem,
        isActive: skill.isActive,
      })),
    )
    .onConflictDoNothing({ target: outreachSkills.slug });
}

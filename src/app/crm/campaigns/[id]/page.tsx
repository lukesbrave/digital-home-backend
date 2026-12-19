'use client';

/**
 * /crm/campaigns/[id] — a draft opens in the builder; a launched campaign
 * opens as its report. See CampaignBuilder.
 */
import { use } from 'react';
import { CampaignBuilder } from '@/components/crm/CampaignBuilder';

export default function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <CampaignBuilder campaignId={id} />;
}

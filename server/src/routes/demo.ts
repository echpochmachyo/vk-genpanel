import { Router } from 'express';
import { getAppSecret } from '../config.js';
import { encryptSecret, secretHint } from '../lib/crypto.js';
import { newId } from '../lib/text.js';
import { seedExampleWorkflow } from '../services/seed.js';
import { getPublicSettings, updateSettings } from '../services/settings.js';
import {
  createCommunity,
  findDemoCommunity,
  getDefaultWorkflow,
  listWorkflows,
} from '../store.js';

export const demoRouter = Router();

const DEMO_GROUP_ID = 900000001;
const DEMO_NAME = 'Демо-паблик «Вдохновение»';
const DEMO_SCREEN_NAME = 'demo_inspiration';

demoRouter.post('/start', (_req, res) => {
  seedExampleWorkflow();
  const settings = updateSettings({ demoMode: true });

  let community = findDemoCommunity();
  let created = false;
  if (!community) {
    const demoToken = 'demo-mode-token';
    community = createCommunity({
      id: newId(),
      name: DEMO_NAME,
      screenName: DEMO_SCREEN_NAME,
      vkGroupId: DEMO_GROUP_ID,
      ownerId: -DEMO_GROUP_ID,
      avatarUrl: null,
      color: '#8B5CF6',
      isDemo: true,
      tokenEncrypted: encryptSecret(demoToken, getAppSecret()),
      tokenHint: secretHint(demoToken),
      defaultWorkflowId: getDefaultWorkflow()?.id ?? null,
    });
    created = true;
  }

  res.status(created ? 201 : 200).json({
    settings,
    community,
    workflows: listWorkflows(),
    defaultWorkflowId: getDefaultWorkflow()?.id ?? null,
    publicSettings: getPublicSettings(),
  });
});

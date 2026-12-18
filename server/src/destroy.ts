import type { Core } from '@strapi/strapi';
import { stopRetentionSweep } from './services/modules/ecommerce/retentionSweep';
import { stopCttJobs } from './services/modules/ecommerce/providers/carriers/ctt/jobs';

const destroy = ({ strapi }: { strapi: Core.Strapi }) => {
  stopRetentionSweep();
  stopCttJobs();
};

export default destroy;

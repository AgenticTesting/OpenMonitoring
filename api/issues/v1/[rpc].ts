export const config = { runtime: 'edge' };

import { createDomainGateway, serverOptions } from '../../../server/gateway';
import { createIssuesServiceRoutes } from '../../../src/generated/server/worldmonitor/issues/v1/service_server';
import { issuesHandler } from '../../../server/worldmonitor/issues/v1/handler';

export default createDomainGateway(createIssuesServiceRoutes(issuesHandler, serverOptions));

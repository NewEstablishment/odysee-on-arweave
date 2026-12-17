import { apiLog } from 'analytics/apiLog';
import { events } from 'analytics/events';
import type { ApiLog } from 'analytics/apiLog';
import type { Events } from 'analytics/events';
let gAnalyticsEnabled = false;
// ****************************************************************************
// ****************************************************************************
export type Analytics = {
  readonly enabled: boolean;
  setState: (enable: boolean) => void;
  // Enables/disables logging.
  setUser: (arg0: Record<string, any>) => void;
  apiLog: ApiLog;
  // Legacy logging interface that uses internal-apis.
  event: Events;
  // General event-logging. Currently inactive.
  error: (arg0: string) => Promise<any>;
  // Logging using internal-apis.
  toggleThirdParty: (enabled: boolean) => void;
};
// ****************************************************************************
// ****************************************************************************
const analytics: Analytics = {
  get enabled() {
    return gAnalyticsEnabled;
  },
  setState: (enable: boolean) => {
    gAnalyticsEnabled = enable;
    analytics.apiLog.setState(gAnalyticsEnabled);
    analytics.event.setState(gAnalyticsEnabled);
  },
  apiLog: apiLog,
  event: events,
  error: (message) => {
    return analytics.apiLog.desktopError(message);
  },
  setUser: (userId: Record<string, any>) => {
    analytics.event.setUser(userId as any); // Pass on to other submodules if needed...
  },
  toggleThirdParty: (enabled: boolean): void => {
    // Retained to keep things compiling. We don't do third-party analytics,
    // so this can be removed, but together with the redux state.
  },
};
analytics.setState(IS_WEB);
export default analytics;

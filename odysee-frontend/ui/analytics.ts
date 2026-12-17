import { apiLog } from 'analytics/apiLog';
import type { ApiLog } from 'analytics/apiLog';
let gAnalyticsEnabled = false;
// ****************************************************************************
// ****************************************************************************
export type Analytics = {
  readonly enabled: boolean;
  setState: (enable: boolean) => void;
  // Enables/disables logging.
  apiLog: ApiLog;
  // Legacy logging interface that uses internal-apis.
  error: (arg0: string) => Promise<any>;
  // Logging using internal-apis.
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
  },
  apiLog: apiLog,
  error: (message) => {
    return analytics.apiLog.desktopError(message);
  },
};
analytics.setState(IS_WEB);
export default analytics;

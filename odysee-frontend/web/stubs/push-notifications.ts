// Static-manifest builds ship without the Firebase push client: there is no
// origin-root service worker to register under a path manifest. Same shape as
// $web/src/push-notifications reports in an unsupported browser.
const unsupported = () =>
  Promise.reject(new Error('Push notifications are not supported in this browser environment.'));

export default {
  supported: false,
  ready: Promise.resolve(),
  subscribe: unsupported,
  unsubscribe: unsupported,
  subscribed: unsupported,
  reconnect: unsupported,
  disconnect: unsupported,
  validate: unsupported,
};

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from '@voidzero-dev/vite-plus-test';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('omits the hover date from both placeholders when a claim has no date', async () => {
  vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19573'), navigator: { language: 'en' } });
  const { default: DateTime } = await import('./view');
  const { default: DateTimeClaim } = await import('component/dateTimeClaim');
  const uri = 'lbry://video';
  const claims = { byId: { video: { value: {}, meta: { creation_timestamp: 0 } } }, claimsByUri: { [uri]: 'video' } };
  const store = configureStore({ reducer: () => ({ claims }) });
  const html = renderToStaticMarkup(
    <Provider store={store}>
      <DateTimeClaim uri={uri} />
      <DateTime uri={uri} timeAgo />
    </Provider>
  );
  expect(html).toBe('<span class="date_time">...</span>'.repeat(2));
});

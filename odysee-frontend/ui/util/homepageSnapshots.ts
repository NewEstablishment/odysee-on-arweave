import * as ICONS from 'constants/icons';
import { fetchHyperbeamNodeAddress } from 'util/hyperbeam';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { readHomepage } from 'util/homepageReceipt';

export async function fetchHomepageSnapshots(language: string, show: (homepage: Record<string, any>) => void) {
  const node = hyperbeamNodeBase();
  const address = fetchHyperbeamNodeAddress();
  const current = Math.floor(Date.now() / 3_600_000);
  let newest = 0;

  // Only the parenthesised request participates in computation identity.
  // Promise.any releases the language switch as soon as one hour is usable.
  // The other request keeps running and may still advance the page.
  await Promise.any(
    [current, current - 1].map(async (hour) => {
      const path = `(${process.env.HOMEPAGE_SCRIPT_ID}~lua@5.3a/homepage&language=${encodeURIComponent(language)}&hour+integer=${hour})`;
      const response = await fetch(`${node}/${path}`, {
        credentials: 'omit',
        headers: { accept: 'application/x.ao.httpsig' },
        signal: AbortSignal.timeout(300_000),
      });
      const homepage = await readHomepage(
        response,
        await address,
        process.env.HOMEPAGE_SCRIPT_BASE,
        process.env.HOMEPAGE_PLAN_ID,
        language,
        hour
      );
      if (hour > newest) {
        newest = hour;
        show(homepage);
      }
    })
  );
}

export function withLocalContentCategory(homepage: Record<string, any> | null): Record<string, any> | null {
  if (!homepage) return null;
  const categories = homepage.categories || {};
  const { LOCAL_CONTENT: configuredLocalContent, ...snapshotCategories } = categories;
  return {
    ...homepage,
    categories: {
      LOCAL_CONTENT: {
        name: 'local-content',
        label: 'Local content',
        icon: ICONS.LOCAL_CONTENT,
        sortOrder: -1,
        pageSize: 12,
        claimType: ['stream'],
        order: 'new',
        ...configuredLocalContent,
        includeFuture: true,
        homepageEligible: true,
      },
      ...snapshotCategories,
    },
  };
}

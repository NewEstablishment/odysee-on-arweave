/**
 * Analytics types.
 */

type Recsys = {
  entries: Record<string, RecsysEntry>;
  [key: string]: any;
};

type RecsysEntry = {
  claimId: string;
  pageLoadedAt: number;
  events: Array<any>;
  uuid?: string;
  parentUuid?: string;
  uid?: number | string;
  [key: string]: any;
};

import React from 'react';
import { offerLegacyMigration } from 'util/legacyMigration';

const LegacyMigrationDialog = React.lazy(
  () =>
    import(
      './view'
      /* webpackChunkName: "legacyMigration" */
    )
);

// Asked once per page load: the dialog and its wallet code load only when
// there is an account to move.
export default function LegacyMigration() {
  const [offer] = React.useState(offerLegacyMigration);
  if (!offer) return null;
  return (
    <React.Suspense fallback={null}>
      <LegacyMigrationDialog />
    </React.Suspense>
  );
}

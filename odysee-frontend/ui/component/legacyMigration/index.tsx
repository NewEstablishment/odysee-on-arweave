import React from 'react';
import { legacyMigrationSource } from 'util/legacyMigration';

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
  const [source] = React.useState(legacyMigrationSource);
  if (!source) return null;
  return (
    <React.Suspense fallback={null}>
      <LegacyMigrationDialog source={source} />
    </React.Suspense>
  );
}

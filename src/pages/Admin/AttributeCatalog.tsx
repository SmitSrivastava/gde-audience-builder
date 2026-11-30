import React, { useEffect, useState } from 'react';
import { Database, RefreshCw, FileSpreadsheet, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getPlannerMetadata, type PlannerMetadata } from '@/lib/plannerMetadata';

const AttributeCatalog = () => {
  const [metadata, setMetadata] = useState<PlannerMetadata | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(false);
    try {
      setMetadata(await getPlannerMetadata());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  return (
    <div className="space-y-6">
      <div className="bg-card rounded-lg p-6 neon-border">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <FileSpreadsheet size={20} className="text-primary" /> Attribute Catalog
          </h3>
          <Button onClick={() => void load()} disabled={loading} variant="ghost" size="icon" title="Refresh catalogue" aria-label="Refresh catalogue">
            <RefreshCw size={16} />
          </Button>
        </div>
        <div className="flex items-start gap-3 text-sm text-muted-foreground">
          <LockKeyhole size={18} className="shrink-0 text-primary" />
          <span>Read-only catalogue summary. Uploads and deletion are restricted to trusted backend administration.</span>
        </div>
      </div>
      <div className="bg-card rounded-lg p-6 neon-border">
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <Database size={18} className="text-primary" />
          <h3 className="text-lg font-semibold text-foreground">Current Catalog</h3>
          {metadata && <span className="text-xs text-muted-foreground">{metadata.attribute_count.toLocaleString()} values · {metadata.fields.length} fields</span>}
        </div>
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p role="alert" className="text-sm text-muted-foreground">The catalogue summary is unavailable right now. Please retry.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 text-sm text-foreground">
            {(metadata?.fields || []).map(field => <li key={field} className="border-b border-border py-2">{field}</li>)}
          </ul>
        )}
      </div>
    </div>
  );
};

export default AttributeCatalog;

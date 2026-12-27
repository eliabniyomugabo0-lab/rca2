'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Tables published on supabase_realtime (migrations 00001/00024/00025) whose
 * changes should refresh whatever page the user is on — Events & Calendar,
 * Tasks, Announcements/RCA Connect, Documents & Approvals, Inventory,
 * Audit Log and the Delivery Monitor. Row visibility still follows RLS for
 * the signed-in user; bursts are throttled to one refresh per second.
 * (notifications are handled separately by NotificationRealtimeListener,
 * filtered to the current user.)
 */
const REALTIME_TABLES = [
  'events',
  'tasks',
  'announcements',
  'documents',
  'document_steps',
  'inventory_transactions',
  'inventory_items',
  'audit_logs',
  'notification_deliveries',
] as const;

export function RealtimeRefreshListener() {
  const router = useRouter();
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    const supabase = createClient();
    let channel = supabase.channel('app-realtime-refresh');
    for (const table of REALTIME_TABLES) {
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        () => {
          const now = Date.now();
          if (now - lastRefreshRef.current < 1000) return;
          lastRefreshRef.current = now;
          router.refresh();
        },
      );
    }
    channel.subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [router]);

  return null;
}

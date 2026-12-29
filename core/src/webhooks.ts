export interface WebhookTarget {
  id: string;
  kind: 'discord' | 'http';
  url: string;
  events: string[];
}

export async function dispatchWebhook(
  target: WebhookTarget,
  event: string,
  title: string,
  description: string,
): Promise<boolean> {
  if (!target.events.includes(event) && !target.events.includes('*')) {
    return false;
  }

  const body =
    target.kind === 'discord'
      ? JSON.stringify({
          embeds: [
            {
              title,
              description,
              color: 0x3b82f6,
              timestamp: new Date().toISOString(),
            },
          ],
        })
      : JSON.stringify({
          event,
          title,
          description,
          ts: new Date().toISOString(),
        });

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(target.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (res.ok) return true;
    } catch {
      // Retry with backoff
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  return false;
}

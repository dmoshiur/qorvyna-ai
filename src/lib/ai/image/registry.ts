// Image generation is a media service, not a language model: prompts are
// written and understood by QORVYNA's active conversation model.

import "server-only";
import type { ImageProvider, ImageProviderId } from "@/lib/ai/image/provider";
import { togetherImageProvider } from "@/lib/ai/image/together-provider";
import { cloudflareImageProvider } from "@/lib/ai/image/cloudflare-provider";

const PROVIDERS: Record<ImageProviderId, ImageProvider> = {
  together: togetherImageProvider,
  cloudflare: cloudflareImageProvider,
};

export function getImageProvider(id: ImageProviderId): ImageProvider {
  return PROVIDERS[id] ?? togetherImageProvider;
}

export function listImageProviders(): Array<{ id: ImageProviderId; label: string; models: Array<{ id: string; label: string }> }> {
  return Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, models: [...p.models] }));
}

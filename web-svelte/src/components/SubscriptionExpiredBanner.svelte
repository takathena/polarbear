<script lang="ts">
  import { Info } from "lucide-svelte";
  import { t } from "../lib/i18n";
  import { daysUntil, type Lang } from "../lib/pb";
  import { devices, selectedDeviceId, lang as langStore } from "../lib/store";

  let { class: className = "", lang: langProp }: { class?: string; lang?: Lang } = $props();
  const lang = $derived(langProp ?? $langStore);
  const device = $derived($devices.find((d) => d.id === $selectedDeviceId));
  const sub = $derived(device?.subscription);
  const expired = $derived(!!device && !!sub && (sub.status !== "active" || daysUntil(sub.expiresAt) <= 0));
</script>

{#if expired && device && sub}
  <div class={`flex items-start gap-2.5 rounded-[12px] border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm ${className}`}>
    <Info class="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
    <div>
      <p class="font-semibold text-destructive">
        {sub.plan === "trial"
          ? lang === "id"
            ? "Masa trial berakhir — aktifkan paket untuk melanjutkan."
            : "Trial ended — activate a plan to continue."
          : t(lang, "subExpiredBanner")}
      </p>
      <p class="mt-0.5 text-xs text-muted-foreground">HTTP 402 · X-Device-Token · {t(lang, "device")}: {device.serial || "—"}</p>
    </div>
  </div>
{/if}

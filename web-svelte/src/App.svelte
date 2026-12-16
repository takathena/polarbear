<script lang="ts">
  import { onMount } from 'svelte'
  import Toasts from './components/Toasts.svelte'
  import MainApp from './MainApp.svelte'
  import SharePage from './pages/SharePage.svelte'
  import ReportPage from './pages/ReportPage.svelte'
  import { setView } from './lib/store'

  let path = $state(window.location.pathname)

  onMount(() => {
    const onPop = () => {
      path = window.location.pathname
      if (path === '/admin') setView('admin')
    }
    window.addEventListener('popstate', onPop)
    if (path === '/admin') setView('admin')
    return () => window.removeEventListener('popstate', onPop)
  })

  const shareMatch = $derived(path.match(/^\/share\/(.+)$/))
  const shareToken = $derived(shareMatch ? decodeURIComponent(shareMatch[1]) : null)
</script>

<Toasts />
{#if shareToken}
  <SharePage token={shareToken} />
{:else if path === '/report'}
  <ReportPage />
{:else}
  <MainApp />
{/if}

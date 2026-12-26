import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { SideNav, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Theme } from "@astryxdesign/core/theme";
import { TopNav } from "@astryxdesign/core/TopNav";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import {
  Activity,
  Disc3,
  Download,
  ListPlus,
  Play,
  Pause,
  Sliders,
  Terminal,
  Users
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  activateProfile,
  addAccount,
  addToQueue,
  cancelSpotifyCooldown,
  checkServerHealth,
  clearAllPending,
  clearCompletedDownloads,
  clearFailedDownloads,
  clearLogs,
  configureYouTubeAuthentication,
  DEFAULT_CONFIG,
  DEFAULT_PROFILES,
  deleteProfile,
  executeQueueAction,
  executeQueueBatchAction,
  fetchAccountHealth,
  fetchAccounts,
  fetchDownloadQueue,
  fetchLogs,
  fetchOTSConfig,
  fetchPendingQueue,
  fetchProfiles,
  fetchSystemDiagnostics,
  reconnectAccounts,
  removeAccount,
  removePendingItems,
  resetOTSConfig,
  retryFailedDownloads,
  saveOTSConfig,
  saveProfile,
  setQueuePaused,
  fetchQueueProgress,
  type QueueProgress,
  updateOTSConfigValue,
  uploadYouTubeCookies
} from "./lib/api";
import { useNotifications } from "./lib/notifications";
import {
  AccountHealth,
  AccountItem,
  CooldownState,
  DownloadProfile,
  DownloadQueueItem,
  LogEntry,
  OTSConfig,
  ParsingJob,
  PendingQueueItem,
  QueueBatchAction,
  SearchResultItem,
} from "./types";

import { AccountsManager } from "./components/AccountsManager";
import { DiagnosticsPanel } from "./components/DiagnosticsPanel";
import { DownloadQueue, formatCooldownTime } from "./components/DownloadQueue";
import { LogViewer } from "./components/LogViewer";
import { NotificationBanner } from "./components/NotificationBanner";
import { ParsingPendingQueue } from "./components/ParsingPendingQueue";
import { SettingsPage } from "./components/SettingsPage";

type NavigationTab = "parsing" | "queue" | "accounts" | "settings" | "diagnostics" | "logs";

export const uuid = Math.random().toString(36).substring(2, 7)

function remainingTime(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 1) return "Under a minute left";
  if (minutes < 60) return `~${minutes} min left`;
  return `~${Math.floor(minutes / 60)}h ${minutes % 60}m left`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavigationTab>("parsing");
  const {
    notifications,
    addNotification,
    dismissNotification,
  } = useNotifications(`ots-user-${uuid}`);

  // App Data States
  const [config, setConfig] = useState<OTSConfig>(DEFAULT_CONFIG);
  const [queue, setQueue] = useState<DownloadQueueItem[]>([]);
  const [parsingJobs, setParsingJobs] = useState<ParsingJob[]>([]);
  const [pendingQueue, setPendingQueue] = useState<PendingQueueItem[]>([]);
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [accountHealth, setAccountHealth] = useState<AccountHealth | null>(null);
  const [profiles, setProfiles] = useState<DownloadProfile[]>(DEFAULT_PROFILES);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [progress, setProgress] = useState<QueueProgress>();
  const [changingPause, setChangingPause] = useState(false);
  const downloadsPaused = progress?.paused ?? false;
  const processed = progress ? progress.downloaded + progress.skipped + progress.failed : 0;
  const [cooldown, setCooldown] = useState<CooldownState | null>(null);
  const [serverStatus, setServerStatus] = useState<"online" | "offline">("online");

  // Load initial data
  useEffect(() => {
    async function loadData() {
      try {
        const [
          health,
          cfg,
          q,
          pQueue,
          accs,
          profs,
          lgs,
          acctHealth,
          diag,
        ] = await Promise.all([
          checkServerHealth().catch(() => ({ status: "offline" as const, version: "", target: "" })),
          fetchOTSConfig().catch(() => DEFAULT_CONFIG),
          fetchDownloadQueue().catch(() => []),
          fetchPendingQueue().catch(() => []),
          fetchAccounts().catch(() => []),
          fetchProfiles().catch(() => DEFAULT_PROFILES),
          fetchLogs().catch(() => []),
          fetchAccountHealth().catch(() => null),
          fetchSystemDiagnostics().catch(() => null),
        ]);

        setServerStatus(health.status);
        setConfig(cfg);
        setQueue(q);
        setPendingQueue(pQueue);
        setAccounts(accs);
        setAccountHealth(acctHealth);
        setProfiles(profs);
        setLogs(lgs);
        setCooldown(diag?.cooldown ?? null);
      } catch (err) {
        console.error("Initialization error", err);
      }
    }

    loadData();
  }, []);

  useEffect(() => {
    const handleCooldown = (e: Event) => {
      const detail = (e as CustomEvent<CooldownState>).detail;
      if (detail) {
        setCooldown(detail);
      }
    };
    window.addEventListener("ots:cooldown", handleCooldown);
    return () => window.removeEventListener("ots:cooldown", handleCooldown);
  }, []);

  useEffect(() => {
    if (!cooldown?.active || cooldown.seconds_remaining <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => {
        if (!prev || !prev.active) return prev;
        const nextRemaining = Math.max(0, prev.seconds_remaining - 1);
        return {
          ...prev,
          seconds_remaining: nextRemaining,
          active: nextRemaining > 0,
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown?.active, cooldown?.until]);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function refresh() {
      try {
        const state = await fetchQueueProgress();
        if (!stopped) setProgress(state);
      } catch {
        if (!stopped) setProgress(undefined);
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, 2000);
      }
    }
    if (!changingPause) refresh();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [changingPause]);

  // Only reload large lists when items move. Chunk updates arrive over SSE.
  useEffect(() => {
    let current = true;
    Promise.all([fetchDownloadQueue(), fetchPendingQueue()]).then(([items, waiting]) => {
      if (current) {
        setQueue(items);
        setPendingQueue(waiting);
      }
    }).catch(console.error);
    return () => { current = false; };
  }, [progress?.pending, progress?.total, processed, downloadsPaused]);

  useEffect(() => {
    const update = (event: Event) => {
      const item = (event as CustomEvent<DownloadQueueItem>).detail;
      setQueue(items => items.map(row => row.local_id === item.local_id ? item : row));
    };
    window.addEventListener("ots:progress", update);
    return () => window.removeEventListener("ots:progress", update);
  }, []);

  // Parsing & Pending Action Handlers
  const handleParseUrl = async (url: string, profileId?: string, autoQueue?: boolean) => {
    try {
      await addToQueue(url);
    } catch (err) {
      addNotification({
        title: `Url: ${url}`,
        message: err instanceof Error ? err.message : "Could not add URL",
        status: "error",
      });
      return false;
    }
    addNotification({
      title: `Url: ${url}`,
      message: `Added to Parsing Queue`,
    });
    return true;
  };

  const handleCancelJob = async (jobId: string) => {
    return
  };

  const handleDeleteJob = async (jobId: string) => {
    return
  };

  const handleClearCompletedJobs = async () => {
    return
  };

  const handleQueuePendingItems = async (itemIds: string[], profileId?: string) => {
    const [pending, updatedQueue] = await Promise.all([
      fetchPendingQueue(),
      fetchDownloadQueue(),
    ]);
    

    if (updatedQueue != queue) {
      addNotification({
        title: `Queued ${updatedQueue.length} track(s)`,
        message: `Transferred ${updatedQueue.length} parsed track(s) to the download queue.`,
        status: "Downloading",
        thumbnail: updatedQueue[0].thumbnail,
      });
    }
    setPendingQueue(pending);
    setQueue(updatedQueue);
  };

  const handleRemovePendingItems = async (itemIds: string[]) => {
    await removePendingItems(itemIds);
    const pending = await fetchPendingQueue();
    setPendingQueue(pending);
  };

  const handleClearAllPending = async () => {
    await clearAllPending();
    setPendingQueue([]);
  };

  const handleRefreshParsingQueue = async () => {
    const [pending] = await Promise.all([
      fetchPendingQueue(),
    ]);
    setPendingQueue(pending);
  };

  // Queue actions
  const handleCancelCooldown = async () => {
    try {
      const nextCooldown = await cancelSpotifyCooldown();
      setCooldown(nextCooldown);
    } catch (err) {
      addNotification({
        title: "Cooldown Cancel Failed",
        message: err instanceof Error ? err.message : "Could not cancel cooldown",
        status: "error",
      });
    }
  };

  const handlePauseToggle = async () => {
    setChangingPause(true);
    try {
      await setQueuePaused(!downloadsPaused);
      setProgress(await fetchQueueProgress());
    } catch {
      addNotification({ title: "Queue unavailable", message: "Could not confirm the pause state.", status: "error" });
    } finally {
      setChangingPause(false);
    }
  };

  const handleQueueAction = async (
    local_id: number,
    action: "cancel" | "delete" | "retry"
  ) => {
    await executeQueueAction(local_id, action);
    const updatedQueue = await fetchDownloadQueue();
    setQueue(updatedQueue);
  };

  const handleBatchAction = async (
    local_ids: number[],
    action: QueueBatchAction,
    options?: any
  ) => {
    await executeQueueBatchAction(local_ids, action, options);
    const updatedQueue = await fetchDownloadQueue();
    setQueue(updatedQueue);
  };

  const handleClearCompleted = async () => {
    await clearCompletedDownloads();
    const updatedQueue = await fetchDownloadQueue();
    setQueue(updatedQueue);
  };

  const handleClearFailed = async () => {
    await clearFailedDownloads();
    const updatedQueue = await fetchDownloadQueue();
    setQueue(updatedQueue);
  };

  const handleRetryFailed = async () => {
    await retryFailedDownloads();
    const updatedQueue = await fetchDownloadQueue();
    setQueue(updatedQueue);
  };

  const handleReorder = async (local_ids: string[]) => {
    return
  };

  // Accounts actions
  const handleAddAccount = async (service: string, credentials: any) => {
    const newAcc = await addAccount(service, credentials);
    const [updatedAccounts, updatedHealth] = await Promise.all([
      fetchAccounts(),
      fetchAccountHealth(),
    ]);
    setAccounts(updatedAccounts);
    setAccountHealth(updatedHealth);

    addNotification({
      title: "Account Connected",
      message: `Successfully connected ${service.toUpperCase()} worker account.`,
      status: "success",
    });
    return newAcc;
  };

  const handleRemoveAccount = async (uuid: string) => {
    const success = await removeAccount(uuid);
    const [updatedAccounts, updatedHealth] = await Promise.all([
      fetchAccounts(),
      fetchAccountHealth(),
    ]);
    setAccounts(updatedAccounts);
    setAccountHealth(updatedHealth);
    return success;
  };

  const handleRefreshAccounts = async () => {
    const [updatedAccounts, updatedHealth] = await Promise.all([
      fetchAccounts(),
      fetchAccountHealth(),
    ]);
    setAccounts(updatedAccounts);
    setAccountHealth(updatedHealth);
    return updatedAccounts;
  };

  const handleReconnectWorkers = async () => {
    const success = await reconnectAccounts();
    const [updatedAccounts, updatedHealth] = await Promise.all([
      fetchAccounts(),
      fetchAccountHealth(),
    ]);
    setAccounts(updatedAccounts);
    setAccountHealth(updatedHealth);
    return success;
  };

  // Settings actions
  const handleUpdateConfigValue = async (
    key: string,
    value: any,
  ): Promise<boolean> => {
    const ok = await updateOTSConfigValue(key, value);
    if (ok) {
      setConfig((prev) => ({ ...prev, [key]: value }));
      return true
    }
    return false
  };

  const handleSaveConfig = async () => {
    await saveOTSConfig();

    addNotification({
      title: "Configuration Saved",
      message: "SpotifyDL settings and profile parameters have been saved.",
      status: "success",
    });
    return true;
  };

  const handleResetConfig = async () => {
    const def = await resetOTSConfig();
    setConfig(def);
  };

  // Profiles actions
  const handleActivateProfile = async (profileId: string) => {
    await activateProfile(profileId);
    const profs = await fetchProfiles();
    setProfiles(profs);
    setConfig((prev) => ({ ...prev, active_download_profile: profileId }));
    return;
  };

  const handleSaveProfile = async (profile: DownloadProfile) => {
    const saved = await saveProfile(profile);
    const profs = await fetchProfiles();
    setProfiles(profs);
    return saved;
  };

  const handleDeleteProfile = async (profileId: string) => {
    const deleted = await deleteProfile(profileId);
    const profs = await fetchProfiles();
    setProfiles(profs);
    return deleted;
  };

  // Logs actions
  const handleClearLogs = async () => {
    await clearLogs();
    setLogs([]);
  };

  const handleRefreshLogs = async () => {
    const updatedLogs = await fetchLogs();
    setLogs(updatedLogs);
  };

  // Counts for navigation badges
  const activeDownloadsCount = queue.filter((i) => i.item_status === "Downloading").length;
  const waitingCount = queue.filter((i) => i.item_status === "Waiting").length;
  const pendingCount = activeDownloadsCount + waitingCount;

  return (
    <Theme theme={neutralTheme} mode="dark">
      <AppShell
        height="fill"
        contentPadding={4}
        variant="elevated"
        topNav={
          <TopNav
            label="SpotifyDL Main Navigation"
            heading={
              <div className="flex items-center gap-2.5 py-1">
                <div className="w-8 h-8 rounded-lg bg-frost flex items-center justify-center text-neutral-950 shadow-xs">
                  <Disc3 className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-sm tracking-tight text-neutral-900 dark:text-neutral-100">
                      SpotifyDL
                    </span>
                  </div>
                </div>
              </div>
            }
            centerContent={
              <div className="flex items-center gap-2 text-xs font-medium">
                {serverStatus === "offline" && <span role="alert" className="text-red-500">Disconnected</span>}
                {cooldown?.active && (
                  <>
                    <span className="text-amber-600 dark:text-amber-400 font-medium">
                      Cooldown {formatCooldownTime(cooldown.seconds_remaining)}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelCooldown}
                      className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-400 font-medium cursor-pointer transition"
                      id="btn-top-cancel-cooldown"
                    >
                      Skip
                    </button>
                  </>
                )}
                {activeDownloadsCount > 0 && (
                  <>
                    <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                      {activeDownloadsCount} active download{activeDownloadsCount > 1 ? "s" : ""}
                    </span>
                  </>
                )}
              </div>
            }
          />
        }
        sideNav={
          <SideNav
            collapsible={true}
          >
            <SideNavSection title="Downloader">
              <SideNavItem
                label="Parsing & Pending"
                icon={<ListPlus className="w-4 h-4" />}
                isSelected={activeTab === "parsing"}
                onClick={() => setActiveTab("parsing")}
                endContent={
                  pendingQueue.length > 0 ? (
                    <Badge variant="warning" label={String(pendingQueue.length)} />
                  ) : undefined
                }
              />
              <SideNavItem
                label="Download Queue"
                icon={<Download className="w-4 h-4" />}
                isSelected={activeTab === "queue"}
                onClick={() => setActiveTab("queue")}
                endContent={
                  pendingCount > 0 ? (
                    <Badge variant="info" label={String(pendingCount)} />
                  ) : (
                    <span className="text-[11px] text-neutral-400 font-mono">{queue.length}</span>
                  )
                }
              />
              <SideNavItem
                label="Media Accounts"
                icon={<Users className="w-4 h-4" />}
                isSelected={activeTab === "accounts"}
                onClick={() => setActiveTab("accounts")}
                endContent={
                  <Badge variant="success" label={String(accounts.length)} />
                }
              />
            </SideNavSection>

            <SideNavSection title="System">
              <SideNavItem
                label="Settings"
                icon={<Sliders className="w-4 h-4" />}
                isSelected={activeTab === "settings"}
                onClick={() => setActiveTab("settings")}
              />
              <SideNavItem
                label="Diagnostics"
                icon={<Activity className="w-4 h-4" />}
                isSelected={activeTab === "diagnostics"}
                onClick={() => setActiveTab("diagnostics")}
              />
              <SideNavItem
                label="Event Logs"
                icon={<Terminal className="w-4 h-4" />}
                isSelected={activeTab === "logs"}
                onClick={() => setActiveTab("logs")}
                endContent={
                  <span className="text-[11px] font-mono text-neutral-400">
                    {logs.length}
                  </span>
                }
              />
            </SideNavSection>
          </SideNav>
        }
      >
        {/* Main Content View Container */}
        <div className="max-w-7xl mx-auto pb-8">
          {progress && (progress.total > 0 || downloadsPaused) && (
            <section aria-label="Overall download progress" className="mb-4 flex items-center gap-4 rounded-xl border border-neutral-600 bg-neutral-800 px-4 py-3">
              <button type="button" disabled={changingPause} onClick={handlePauseToggle}
                className="inline-flex items-center gap-2 rounded-lg bg-frost text-neutral-950 px-3 py-2 text-xs font-semibold hover:brightness-110 disabled:opacity-60">
                {downloadsPaused ? <Play size={15} /> : <Pause size={15} />}
                {downloadsPaused ? "Resume" : "Pause"}
              </button>
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs tabular-nums">
                  <div className="flex flex-wrap gap-x-3">
                    <strong>{processed} / {progress.total} processed</strong>
                    <span className="text-neutral-300">{progress.downloaded} downloaded</span>
                    {progress.skipped > 0 && <span className="text-neutral-300">{progress.skipped} existing</span>}
                    {progress.failed > 0 && <span className="text-red-300">{progress.failed} failed or unavailable</span>}
                  </div>
                  <span className="text-frost">
                    {downloadsPaused ? "Paused" : processed === progress.total ? "Queue finished" :
                      progress.wait_reason ? "Waiting" : cooldown?.active ? "Cooling down" : progress.eta_seconds == null ? "Estimating time…" :
                      remainingTime(progress.eta_seconds)}
                    {" · "}{Math.floor(100 * processed / Math.max(1, progress.total))}%
                  </span>
                </div>
                <progress aria-label="Queue processed" className="queue-progress block w-full h-1.5"
                  value={processed} max={Math.max(1, progress.total)} />
                {downloadsPaused && progress.pause_reason && (
                  <p role="alert" className="text-xs text-amber-300">{progress.pause_reason}</p>
                )}
                {progress.wait_reason && (
                  <p className="text-xs text-amber-300 tabular-nums">
                    {progress.wait_reason} · {downloadsPaused ? "Cooldown" : "Retry"} in {formatCooldownTime(progress.wait_seconds)}
                  </p>
                )}
              </div>
            </section>
          )}
          {activeTab === "parsing" && (
            <ParsingPendingQueue
              jobs={parsingJobs}
              pendingItems={pendingQueue}
              profiles={profiles}
              activeProfile={config.active_download_profile || ""}
              onChangeActiveProfile={handleActivateProfile}
              onParseUrl={handleParseUrl}
              onCancelJob={handleCancelJob}
              onDeleteJob={handleDeleteJob}
              onClearCompletedJobs={handleClearCompletedJobs}
              onQueuePendingItems={handleQueuePendingItems}
              onRemovePendingItems={handleRemovePendingItems}
              onClearAllPending={handleClearAllPending}
              onRefresh={handleRefreshParsingQueue}
            />
          )}

          {activeTab === "queue" && (
            <DownloadQueue
              queue={queue}
              downloadsPaused={downloadsPaused}
              cooldown={cooldown}
              onCancelCooldown={handleCancelCooldown}
              profiles={profiles}
              activeProfile={config.active_download_profile || ""}
              onClearCompleted={handleClearCompleted}
              onClearFailed={handleClearFailed}
              onRetryFailed={handleRetryFailed}
              onAction={handleQueueAction}
              onBatchAction={handleBatchAction}
              onReorder={handleReorder}
            />
          )}

          {activeTab === "accounts" && (
            <AccountsManager
              accounts={accounts}
              health={accountHealth}
              onAddAccount={handleAddAccount}
              onRemoveAccount={handleRemoveAccount}
              onRefreshAccounts={handleRefreshAccounts}
              onReconnect={handleReconnectWorkers}
              onConfigureYouTubeAuthentication={configureYouTubeAuthentication}
              onUploadYouTubeCookies={uploadYouTubeCookies}
              youtubeAuthenticationMode={config.youtube_authentication_mode}
              youtubeBrowser={config.youtube_browser}
              youtubeCookieFile={config.youtube_cookie_file}
            />
          )}

          {activeTab === "settings" && (
            <SettingsPage
              config={config}
              profiles={profiles}
              activeProfile={config.active_download_profile || ""}
              onUpdateValue={handleUpdateConfigValue}
              onSave={handleSaveConfig}
              onReset={handleResetConfig}
              onActivateProfile={handleActivateProfile}
              onSaveProfile={handleSaveProfile}
              onDeleteProfile={handleDeleteProfile}
            />
          )}

          {activeTab === "diagnostics" && (
            <DiagnosticsPanel
              wsConnected={serverStatus === "online"}
            />
          )}

          {activeTab === "logs" && (
            <LogViewer
              logs={logs}
              onRefresh={handleRefreshLogs}
              onClear={handleClearLogs}
            />
          )}
        </div>
      </AppShell>

      {/* Floating Auto-dismiss Notification Banner Alert */}
      <NotificationBanner
        notifications={notifications}
        onDismiss={dismissNotification}
        disabled={config.disable_download_popups}
      />

    </Theme>
  );
}

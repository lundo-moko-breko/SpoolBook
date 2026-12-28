/**
 * Pure coverage table for every member on `api` in `app/src/api.ts` when a
 * desktop computer is connected to a SpoolBook Hub (Hub mode).
 *
 * Each member is classified as:
 * - "hub":    goes to the Hub (backed by `ALLOWED` in `crates/spoolbook-hub/src/lib.rs`
 *             or a Hub HTTP route).
 * - "here":   stays on this computer (local files, pickers, slicers, OS checks,
 *             updates, donate, or managing this computer's Hub connection).
 * - "hidden": only applies when this computer owns the library folder or runs
 *             the Hub itself (or is a phone-browser pairing helper).
 *
 * This file is a pure lookup table; nothing on screen is hidden yet.
 */

export type HubModeDisposition = "hub" | "here" | "hidden";

export interface HubModeEntry {
  route: HubModeDisposition;
  /** Underlying Tauri/Hub command name when applicable. */
  command?: string;
  /** Short explanation grounded in `crates/spoolbook-hub/src/lib.rs` `ALLOWED`. */
  reason: string;
}

export const HUB_MODE_API: Record<string, HubModeEntry> = {
  // ---- Library & records ----
  status: { route: "hub", command: "get_status", reason: "In Hub ALLOWED; returns the active library's status." },
  setLibrary: { route: "hidden", command: "set_library", reason: "Not in ALLOWED; switches the local library folder on a folder-mode computer." },
  renameLibrary: { route: "hidden", command: "rename_library", reason: "Not in ALLOWED; renaming the library folder is done on the Hub's computer." },
  rescanLibrary: { route: "hub", command: "rescan_library", reason: "In Hub ALLOWED; rescans records on the Hub." },
  reagents: { route: "hub", command: "load_reagents_cmd", reason: "In Hub ALLOWED; loads filament catalog and personal layers from the Hub." },
  printers: { route: "hub", command: "load_printers", reason: "In Hub ALLOWED; loads printer catalog from the Hub." },
  listRecords: { route: "hub", command: "list_records", reason: "In Hub ALLOWED; lists library records from the Hub." },
  saveRecord: { route: "hub", command: "save_record", reason: "In Hub ALLOWED; saves a record to the Hub's library." },
  saveRecords: { route: "hub", command: "save_records", reason: "In Hub ALLOWED; batch-saves records to the Hub's library." },
  deleteRecord: { route: "hub", command: "delete_record", reason: "In Hub ALLOWED; deletes a record from the Hub's library." },
  saveFile: { route: "here", command: "save_file", reason: "Not in ALLOWED; saves an exported file to this computer via the native save dialog." },
  canReadLabels: { route: "hub", reason: "Feature flag backed by read_label, which is in Hub ALLOWED." },
  readLabel: { route: "hub", command: "read_label", reason: "In Hub ALLOWED; reads barcodes/text on the Hub." },

  // ---- Homebridge & sensors ----
  homebridgeStatus: { route: "hidden", command: "homebridge_status", reason: "Not in ALLOWED; Homebridge connection is configured on the Hub's computer." },
  homebridgeConnect: { route: "hidden", command: "homebridge_connect", reason: "Not in ALLOWED; Homebridge credentials belong on the Hub's computer." },
  homebridgeDisconnect: { route: "hidden", command: "homebridge_disconnect", reason: "Not in ALLOWED; Homebridge teardown belongs on the Hub's computer." },
  sensorList: { route: "hidden", command: "sensor_list", reason: "Not in ALLOWED; sensor discovery/linking is configured on the Hub's computer." },
  sensorReadings: { route: "hub", command: "sensor_readings", reason: "In Hub ALLOWED; reads live and historical sensor values from the Hub." },
  sensorRelinkCandidates: { route: "hidden", command: "sensor_relink_candidates", reason: "Not in ALLOWED; sensor relinking is configured on the Hub's computer." },
  sensorRelinkConfirm: { route: "hidden", command: "sensor_relink_confirm", reason: "Not in ALLOWED; sensor relinking is configured on the Hub's computer." },
  familiarList: { route: "hidden", command: "familiar_list", reason: "Not in ALLOWED; Familiars are managed on the Hub's computer." },
  familiarForget: { route: "hidden", command: "familiar_forget", reason: "Not in ALLOWED; forgetting a Familiar is managed on the Hub's computer." },
  sensorError: { route: "hidden", command: "sensor_error", reason: "Not in ALLOWED; local sensor polling diagnostics belong on the Hub's computer." },

  // ---- Live printers & monitor ----
  printersLive: { route: "hub", command: "printers_live", reason: "In Hub ALLOWED; streams live printer state from the Hub." },
  printerLight: { route: "hub", command: "printer_light", reason: "In Hub ALLOWED; toggles a printer's light through the Hub." },
  printerTrend: { route: "hub", command: "printer_trend", reason: "In Hub ALLOWED; reads printer temperature trend from the Hub." },
  printerFan: { route: "hub", command: "printer_fan", reason: "In Hub ALLOWED; adjusts a printer fan through the Hub." },
  printerDry: { route: "hub", command: "printer_dry", reason: "In Hub ALLOWED; starts or stops filament drying through the Hub." },
  printerJob: { route: "hub", command: "printer_job", reason: "In Hub ALLOWED; pauses, resumes, or stops a print through the Hub." },
  printerCamera: { route: "hub", command: "printer_camera", reason: "In Hub ALLOWED; fetches a live camera frame from the Hub." },
  cameraHealth: { route: "hidden", command: "printer_camera_health", reason: "Not in ALLOWED; camera health diagnostics are currently Hub-host only." },
  plateWatch: { route: "hidden", command: "printer_plate_watch", reason: "Not in ALLOWED; plate-clear status check is currently Hub-host only." },
  printerWatchInfo: { route: "hub", command: "printer_watch_info", reason: "In Hub ALLOWED; returns per-printer camera watch info from the Hub." },
  printerThumbnail: { route: "hub", command: "printer_thumbnail", reason: "In Hub ALLOWED; fetches the active job's thumbnail from the Hub." },
  printerHistory: { route: "hub", command: "printer_history", reason: "In Hub ALLOWED; reads recent printer job history from the Hub." },
  printerPrintInfo: { route: "hidden", command: "printer_print_info", reason: "Not in ALLOWED; inspecting a local print file before starting is currently Hub-host only." },
  printerPrintStart: { route: "hidden", command: "printer_print_start", reason: "Not in ALLOWED; starting a print from a local file path is currently Hub-host only." },
  printerTest: { route: "hidden", command: "printer_test", reason: "Not in ALLOWED; testing direct LAN printer connections runs on the Hub's computer." },
  printerBambuTest: { route: "hidden", command: "printer_bambu_test", reason: "Not in ALLOWED; testing Bambu LAN access runs on the Hub's computer." },
  printerBambuCode: { route: "hidden", command: "printer_bambu_code", reason: "Not in ALLOWED; storing Bambu LAN access codes belongs on the Hub's computer." },
  printerBambuHasCode: { route: "hidden", command: "printer_bambu_has_code", reason: "Not in ALLOWED; checking stored Bambu LAN codes belongs on the Hub's computer." },
  printerQueue: { route: "hub", command: "printer_queue", reason: "In Hub ALLOWED; reads the printer's job queue from the Hub." },
  queueStart: { route: "hub", command: "printer_queue_start", reason: "In Hub ALLOWED; starts a queued print through the Hub." },
  queueSave: { route: "hub", command: "printer_queue_save", reason: "In Hub ALLOWED; updates the printer's queue on the Hub." },
  queueRemove: { route: "hub", command: "printer_queue_remove", reason: "In Hub ALLOWED; removes a queued job on the Hub." },
  queueAdd: { route: "hidden", command: "printer_queue_add", reason: "Not in ALLOWED; queuing from a local file path is currently Hub-host only." },
  printerLanes: { route: "hidden", command: "printer_lanes", reason: "Not in ALLOWED; reading printer filament lanes directly is currently Hub-host only." },
  watchFolder: { route: "hidden", command: "printer_watch_folder", reason: "Not in ALLOWED; printer watch folder is a local path on the Hub's computer." },
  setWatchFolder: { route: "hidden", command: "printer_set_watch_folder", reason: "Not in ALLOWED; setting a printer watch folder is local to the Hub's computer." },
  pickWatchFolder: { route: "hidden", reason: "Local folder picker for a Hub-host printer watch folder." },

  // ---- Camera watch ----
  watchStatus: { route: "hub", command: "watch_status", reason: "In Hub ALLOWED; reads camera watch status from the Hub." },
  watchSettings: { route: "hub", command: "watch_settings", reason: "In Hub ALLOWED; saves camera watch settings on the Hub." },
  watchPrinter: { route: "hub", command: "watch_printer", reason: "In Hub ALLOWED; updates per-printer camera watch settings on the Hub." },
  watchTest: { route: "hub", command: "watch_test", reason: "In Hub ALLOWED; starts a camera watch test on the Hub." },
  watchTestResult: { route: "hub", command: "watch_test_result", reason: "In Hub ALLOWED; reads camera watch test results from the Hub." },
  watchFeedback: { route: "hub", command: "watch_feedback", reason: "In Hub ALLOWED; records camera watch feedback on the Hub." },
  watchFrame: { route: "hub", command: "watch_frame", reason: "In Hub ALLOWED; fetches a camera watch frame from the Hub." },
  watchPlate: { route: "hub", command: "watch_plate", reason: "In Hub ALLOWED; fetches the empty-plate reference from the Hub." },
  watchPlateSave: { route: "hub", command: "watch_plate_save", reason: "In Hub ALLOWED; saves the empty-plate reference on the Hub." },
  watchPlateCheck: { route: "hub", command: "watch_plate_check", reason: "In Hub ALLOWED; runs an empty-plate check on the Hub." },

  // ---- Media & timelapses ----
  mediaForPrint: { route: "hub", command: "media_for_print", reason: "In Hub ALLOWED; lists media attached to a print on the Hub." },
  mediaForModel: { route: "hub", command: "media_for_model", reason: "In Hub ALLOWED; lists media attached to a model on the Hub." },
  mediaList: { route: "hub", command: "media_list", reason: "In Hub ALLOWED; lists library media from the Hub." },
  mediaSnapshot: { route: "hub", command: "media_snapshot", reason: "In Hub ALLOWED; takes a camera snapshot on the Hub." },
  mediaPicture: { route: "hub", command: "media_picture", reason: "In Hub ALLOWED; fetches a stored picture from the Hub." },
  mediaTimelapse: { route: "hub", command: "media_timelapse", reason: "In Hub ALLOWED; reads timelapse metadata from the Hub." },
  mediaTimelapseAnalyse: { route: "hidden", command: "media_timelapse_analyse", reason: "Not in ALLOWED; timelapse analysis currently runs only on the Hub's computer." },
  mediaTimelapseExport: { route: "hidden", command: "media_timelapse_export", reason: "Not in ALLOWED; timelapse export to a local path currently runs only on the Hub's computer." },
  mediaExportStatus: { route: "hidden", command: "media_export_status", reason: "Not in ALLOWED; tracks local timelapse export progress." },
  mediaExportCancel: { route: "hidden", command: "media_export_cancel", reason: "Not in ALLOWED; cancels a local timelapse export." },
  mediaVideo: { route: "hub", command: "media_video", reason: "In Hub ALLOWED; fetches timelapse video info from the Hub." },
  mediaReveal: { route: "hidden", command: "media_reveal", reason: "Not in ALLOWED; reveals a file in the Hub computer's local file manager." },
  mediaSaveCopy: { route: "hidden", command: "media_save_copy", reason: "Not in ALLOWED; copies a local media file on disk." },
  mediaDownloadToken: { route: "hub", command: "media_download_token", reason: "In Hub ALLOWED; mints a short-lived Hub media download token." },
  downloadMedia: { route: "here", reason: "Saves a copy of media onto this computer (uses mediaDownloadToken or native save dialog)." },
  mediaTimelapseTrim: { route: "hub", command: "media_timelapse_trim", reason: "In Hub ALLOWED; trims a timelapse on the Hub." },
  mediaDelete: { route: "hub", command: "media_delete", reason: "In Hub ALLOWED; moves a media item to the Hub's Trash." },
  mediaVideoDownloadUrl: { route: "hub", reason: "Builds a Hub HTTP video stream/download URL." },
  mediaTimelapseLive: { route: "hub", command: "media_timelapse_live", reason: "In Hub ALLOWED; reads live timelapse recording state from the Hub." },
  mediaTimelapseControl: { route: "hub", command: "media_timelapse_control", reason: "In Hub ALLOWED; starts or stops live timelapse recording on the Hub." },

  // ---- Trash ----
  trashList: { route: "hidden", command: "trash_list", reason: "Not in ALLOWED; library Trash management is currently Hub-host only." },
  trashRestore: { route: "hidden", command: "trash_restore", reason: "Not in ALLOWED; restoring from library Trash is currently Hub-host only." },
  trashDelete: { route: "hidden", command: "trash_delete", reason: "Not in ALLOWED; permanent Trash deletion is currently Hub-host only." },
  trashEmpty: { route: "hidden", command: "trash_empty", reason: "Not in ALLOWED; emptying library Trash is currently Hub-host only." },

  // ---- Vault & models ----
  vaultStore: { route: "hub", command: "vault_store", reason: "In Hub ALLOWED; reads the Hub's Vault store status." },
  vaultStoreSet: { route: "hidden", command: "vault_store_set", reason: "Not in ALLOWED; choosing the Vault storage folder belongs on the Hub's computer." },
  vaultStoreSetPath: { route: "hidden", command: "vault_store_set_path", reason: "Not in ALLOWED; setting the Vault folder path belongs on the Hub's computer." },
  vaultStoreCheck: { route: "hidden", command: "vault_store_check", reason: "Not in ALLOWED; inspecting a local Vault folder belongs on the Hub's computer." },
  vaultList: { route: "hub", command: "list_records", reason: "Delegates to list_records (kind: artifact), which is in Hub ALLOWED." },
  vaultInspect: { route: "hidden", command: "vault_inspect", reason: "Not in ALLOWED; inspects a local file/folder/zip on disk before import." },
  vaultAdd: { route: "hidden", command: "vault_add", reason: "Not in ALLOWED; imports from a local filesystem path into the Vault." },
  vaultRevision: { route: "hidden", command: "vault_revision", reason: "Not in ALLOWED; adds a revision from a local filesystem path." },
  vaultUpdate: { route: "hub", command: "vault_update", reason: "In Hub ALLOWED; updates Vault artifact metadata on the Hub." },
  vaultImage: { route: "hub", command: "vault_image", reason: "In Hub ALLOWED; fetches a Vault artifact image from the Hub." },
  vaultOpen: { route: "hidden", command: "vault_open", reason: "Not in ALLOWED; opens a Vault folder/file on the Hub computer's local filesystem." },
  vaultRefresh: { route: "hidden", command: "vault_refresh", reason: "Not in ALLOWED; rescans a Vault folder on the Hub computer's disk." },
  vaultLocate: { route: "hidden", command: "vault_locate", reason: "Not in ALLOWED; relocates a moved Vault folder on the Hub computer's disk." },
  vaultRemove: { route: "hidden", command: "vault_remove", reason: "Not in ALLOWED; removes a Vault artifact from the Hub computer's disk." },
  vaultFound: { route: "hub", command: "vault_found", reason: "In Hub ALLOWED; lists discovered Vault files from the Hub." },
  vaultMakeProject: { route: "hub", command: "vault_make_project", reason: "In Hub ALLOWED; generates a 3MF project on the Hub." },
  portalSites: { route: "here", command: "portal_sites", reason: "Not in ALLOWED; lists model portal windows on this computer." },
  portalOpen: { route: "here", command: "portal_open", reason: "Not in ALLOWED; opens a model site browser window on this computer." },
  portalGo: { route: "here", command: "portal_go", reason: "Not in ALLOWED; navigates a model site browser window on this computer." },
  vaultWatchers: { route: "hub", command: "vault_watchers", reason: "In Hub ALLOWED; lists Vault watchers running on the Hub." },
  vaultWatcherSave: { route: "hub", command: "vault_watcher_save", reason: "In Hub ALLOWED; saves a Vault watcher configuration on the Hub." },
  vaultWatcherDelete: { route: "hub", command: "vault_watcher_delete", reason: "In Hub ALLOWED; deletes a Vault watcher on the Hub." },
  vaultWatcherPause: { route: "hub", command: "vault_watcher_pause", reason: "In Hub ALLOWED; pauses or resumes a Vault watcher on the Hub." },
  vaultWatcherRun: { route: "hub", command: "vault_watcher_run", reason: "In Hub ALLOWED; runs a Vault watcher on the Hub." },
  vaultWatcherTakeover: { route: "hub", command: "vault_watcher_takeover", reason: "In Hub ALLOWED; hands watcher ownership to the Hub." },
  vaultWatcherRetry: { route: "hub", command: "vault_watcher_retry", reason: "In Hub ALLOWED; retries a failed Vault watcher item on the Hub." },
  vaultWatcherDry: { route: "hub", command: "vault_watcher_dry", reason: "In Hub ALLOWED; previews a Vault watcher on the Hub." },
  vaultWatcherName: { route: "hub", command: "vault_watcher_name", reason: "In Hub ALLOWED; previews a Vault watcher naming template on the Hub." },
  vaultReviewCount: { route: "hub", command: "vault_review_count", reason: "In Hub ALLOWED; counts Vault items waiting for incoming review on the Hub." },
  vaultRestore: { route: "hidden", command: "vault_restore", reason: "Not in ALLOWED; restores a Vault artifact from disk." },
  vaultWork: { route: "hub", command: "vault_work", reason: "In Hub ALLOWED; lists Vault working copies on the Hub." },
  vaultWorkKeep: { route: "hub", command: "vault_work_keep", reason: "In Hub ALLOWED; promotes a Vault working copy on the Hub." },
  vaultWorkOverwrite: { route: "hidden", command: "vault_work_overwrite", reason: "Not in ALLOWED; overwrites a Vault file from a local working copy." },
  vaultAddFiles: { route: "hidden", command: "vault_add_files", reason: "Not in ALLOWED; adds local files by path into a Vault artifact." },
  vaultSlicedMatch: { route: "hub", command: "vault_sliced_match", reason: "In Hub ALLOWED; matches a sliced file against loaded spools on the Hub." },
  vaultSlicedKeep: { route: "hub", command: "vault_sliced_keep", reason: "In Hub ALLOWED; keeps a sliced file in the Hub's Vault." },
  vaultSlicedInfo: { route: "hub", command: "vault_sliced_info", reason: "In Hub ALLOWED; reads sliced file summary metadata from the Hub." },
  vaultSlicedSource: { route: "hub", command: "vault_sliced_piece", reason: "Backed by the Hub /api/sliced range route (vault_sliced_piece on local desktop)." },
  vaultProjectSheet: { route: "hub", command: "vault_project_sheet", reason: "In Hub ALLOWED; reads the 3MF project sheet from the Hub." },
  vaultSliceSlicers: { route: "hub", command: "vault_slice_slicers", reason: "In Hub ALLOWED; lists slicers available on the Hub for remote slicing." },
  vaultSliceStart: { route: "hub", command: "vault_slice_start", reason: "In Hub ALLOWED; starts slicing a Vault project on the Hub." },
  vaultSliceStatus: { route: "hub", command: "vault_slice_status", reason: "In Hub ALLOWED; checks slicing progress on the Hub." },
  vaultSliceCancel: { route: "hub", command: "vault_slice_cancel", reason: "In Hub ALLOWED; cancels an active Hub slice job." },
  vaultSliceCurrent: { route: "hub", command: "vault_slice_current", reason: "In Hub ALLOWED; returns the current Hub slice job if any." },
  vaultSlicedQueue: { route: "hub", command: "vault_sliced_queue", reason: "In Hub ALLOWED; queues a Vault sliced file on a printer via the Hub." },
  vaultFileEdit: { route: "hub", command: "vault_file_edit", reason: "In Hub ALLOWED; edits Vault file metadata on the Hub." },
  vaultFileDelete: { route: "hub", command: "vault_file_delete", reason: "In Hub ALLOWED; moves a Vault file to Vault trash on the Hub." },
  vaultTrash: { route: "hub", command: "vault_trash", reason: "In Hub ALLOWED; lists deleted files inside a Vault artifact on the Hub." },
  vaultTrashRestore: { route: "hub", command: "vault_trash_restore", reason: "In Hub ALLOWED; restores a deleted Vault file on the Hub." },
  vaultWorkDiscard: { route: "hidden", command: "vault_work_discard", reason: "Not in ALLOWED; discards a local working copy on disk." },
  vaultWorkOpen: { route: "hidden", command: "vault_work_open", reason: "Not in ALLOWED; opens a local working copy on disk." },
  vaultPath: { route: "hidden", command: "vault_path", reason: "Not in ALLOWED; resolves a local filesystem path inside the Vault." },
  vaultMesh: { route: "hub", command: "vault_mesh", reason: "In Hub ALLOWED; streams a 3D mesh from the Hub for preview." },
  vaultProjectView: { route: "hidden", command: "vault_project_view", reason: "Not in ALLOWED; 3MF plate-by-plate viewer is currently Hub-host only." },
  vaultProjectMesh: { route: "hidden", command: "vault_project_mesh", reason: "Not in ALLOWED; 3MF plate mesh streaming is currently Hub-host only." },
  vaultPartThumb: { route: "hub", command: "vault_part_thumb", reason: "In Hub ALLOWED; fetches a part thumbnail from the Hub." },
  vaultPartsProject: { route: "hub", command: "vault_parts_project", reason: "In Hub ALLOWED; builds a project from selected Vault parts on the Hub." },
  vaultStepRebuild: { route: "hub", command: "vault_step_rebuild", reason: "In Hub ALLOWED; rebuilds a STEP preview mesh on the Hub." },
  vaultRecentProjects: { route: "here", command: "vault_recent_projects", reason: "Not in ALLOWED; lists recent slicer project files on this computer." },

  // ---- Local file & folder pickers ----
  pickModel: { route: "here", reason: "Opens a native file picker on this computer." },
  pickFiles: { route: "here", reason: "Opens a native multi-file picker on this computer." },
  pickAnyFolder: { route: "here", reason: "Opens a native folder picker on this computer." },
  pickSliced: { route: "here", reason: "Opens a native sliced-file picker on this computer." },
  pick3mf: { route: "here", reason: "Opens a native 3MF file picker on this computer." },
  pickFile: { route: "here", reason: "Opens a native file picker on this computer." },
  pickFolder: { route: "here", reason: "Opens a native folder picker on this computer." },

  // ---- Network discovery ----
  networkSettings: { route: "hidden", command: "network_settings", reason: "Not in ALLOWED; LAN printer discovery runs on the Hub's computer." },
  networkSettingsSave: { route: "hidden", command: "network_settings_save", reason: "Not in ALLOWED; LAN printer discovery settings belong on the Hub's computer." },
  networkScan: { route: "hidden", command: "network_scan", reason: "Not in ALLOWED; LAN printer scanning runs on the Hub's computer." },
  networkFinds: { route: "hidden", command: "network_finds", reason: "Not in ALLOWED; LAN printer scan results live on the Hub's computer." },

  // ---- Hub server hosting (this computer acting AS a Hub) ----
  hubStatus: { route: "hidden", command: "hub_status", reason: "Not in ALLOWED; this computer is a Hub client, not hosting its own Hub." },
  hubSetEnabled: { route: "hidden", command: "hub_set_enabled", reason: "Not in ALLOWED; starting/stopping a Hub server only applies in folder mode." },
  hubPairing: { route: "hidden", command: "hub_pair", reason: "Not in ALLOWED; creating pairing links is done on the Hub's computer." },
  hubRevoke: { route: "hidden", command: "hub_revoke", reason: "Not in ALLOWED; revoking paired devices is done on the Hub's computer." },
  hubSetOtherAddresses: { route: "hidden", command: "hub_set_other_addresses", reason: "Not in ALLOWED; Hub network addresses are configured on the Hub's computer." },
  hubWallLink: { route: "hidden", command: "hub_wall_link", reason: "Not in ALLOWED; Hub camera wall links are generated on the Hub's computer." },
  hubSlicerKey: { route: "hidden", command: "hub_slicer_key", reason: "Not in ALLOWED; Hub slicer bridge keys are managed on the Hub's computer." },
  hubSlicerUrls: { route: "hidden", command: "hub_slicer_urls", reason: "Not in ALLOWED; Hub slicer bridge URLs are managed on the Hub's computer." },

  // ---- Phone-browser Hub helpers ----
  pair: { route: "hidden", reason: "Browser/phone /api/pair helper; desktop uses hubLinkConnect instead." },
  hubInfo: { route: "hidden", reason: "Browser/phone /api/hub helper; desktop uses hubLinkStatus instead." },
  forgetHub: { route: "hidden", reason: "Browser/phone token clear helper; desktop uses hubLinkDisconnect instead." },

  // ---- Slicers & presets ----
  slicerList: { route: "here", command: "slicer_list", reason: "Slicers are installed locally on this computer (also in ALLOWED for Hub-side slicing)." },
  slicerSetPath: { route: "here", command: "slicer_set_path", reason: "Not in ALLOWED; sets a local slicer executable path on this computer." },
  slicerSetSwitches: { route: "here", command: "slicer_set_switches", reason: "Not in ALLOWED; sets local slicer integration switches on this computer." },
  presetsScan: { route: "here", command: "presets_scan", reason: "Not in ALLOWED; scans local slicer preset directories on this computer." },
  presetPull: { route: "here", command: "preset_pull", reason: "Not in ALLOWED; pulls a preset from this computer's local slicer." },
  slicerStandards: { route: "here", command: "slicer_standards", reason: "Reads local slicer standard presets on this computer (also in ALLOWED)." },
  standardPair: { route: "here", command: "standard_pair", reason: "Pairs a local slicer standard preset on this computer (also in ALLOWED)." },
  filamentPresets: { route: "here", command: "filament_presets", reason: "Not in ALLOWED; compares library filaments with this computer's local slicers." },
  filamentPresetDetail: { route: "here", command: "filament_preset_detail", reason: "Not in ALLOWED; inspects a local slicer filament preset on this computer." },
  filamentPresetsCast: { route: "here", command: "filament_presets_cast", reason: "Not in ALLOWED; writes filament presets into this computer's local slicers." },
  recipePresets: { route: "here", command: "recipe_presets", reason: "Not in ALLOWED; compares library recipes with this computer's local slicers." },
  recipePresetsCast: { route: "here", command: "recipe_presets_cast", reason: "Not in ALLOWED; writes process recipes into this computer's local slicers." },
  slicerAdded: { route: "here", command: "slicer_added", reason: "Not in ALLOWED; lists presets SpoolBook wrote to this computer's local slicers." },
  slicerTakeOut: { route: "here", command: "slicer_take_out", reason: "Not in ALLOWED; removes a SpoolBook preset from this computer's local slicers." },
  slicerPutBack: { route: "here", command: "slicer_put_back", reason: "Not in ALLOWED; restores a SpoolBook preset in this computer's local slicers." },
  slicerOpen: { route: "here", command: "slicer_open", reason: "Not in ALLOWED; launches a local slicer application on this computer." },
  slicerOpenProject: { route: "here", command: "slicer_open_project", reason: "Opens a 3MF project in a local slicer on this computer (also in ALLOWED)." },
  projectRead: { route: "here", command: "project_read", reason: "Reads a local 3MF project on this computer (also in ALLOWED for Hub files)." },
  calibrationProject: { route: "here", command: "calibration_project", reason: "Not in ALLOWED; generates a calibration 3MF on this computer." },
  slicerAccounts: { route: "here", command: "slicer_accounts", reason: "Reads local slicer account folders on this computer (also in ALLOWED)." },
  slicerBases: { route: "here", command: "slicer_bases", reason: "Not in ALLOWED; reads base preset profiles from this computer's local slicers." },
  presetCastPlan: { route: "here", command: "preset_cast_plan", reason: "Not in ALLOWED; plans preset writes into this computer's local slicers." },
  presetCast: { route: "here", command: "preset_cast", reason: "Not in ALLOWED; writes presets into this computer's local slicers." },
  slicerConnections: { route: "here", command: "slicer_connections", reason: "Reads local slicer printer connections on this computer (also in ALLOWED)." },

  // ---- Log forwarding / SIEM ----
  forwardGet: { route: "hidden", command: "forward_get", reason: "Not in ALLOWED; syslog/SIEM forwarding runs on the Hub's computer." },
  forwardSet: { route: "hidden", command: "forward_set", reason: "Not in ALLOWED; syslog/SIEM targets are configured on the Hub's computer." },
  forwardStatus: { route: "hidden", command: "forward_status", reason: "Not in ALLOWED; syslog/SIEM delivery status belongs to the Hub's computer." },
  forwardSetClientIdentity: { route: "hidden", command: "forward_set_client_identity", reason: "Not in ALLOWED; syslog/SIEM client certs belong on the Hub's computer." },
  forwardClearClientIdentity: { route: "hidden", command: "forward_clear_client_identity", reason: "Not in ALLOWED; syslog/SIEM client certs belong on the Hub's computer." },
  forwardTest: { route: "hidden", command: "forward_test", reason: "Not in ALLOWED; syslog/SIEM test sends run from the Hub's computer." },

  // ---- This computer (OS permissions, power, BLE, updates, donate) ----
  osPermissions: { route: "here", command: "os_permissions", reason: "Not in ALLOWED; checks OS permissions on this computer." },
  osOpenSettings: { route: "here", command: "os_open_settings", reason: "Not in ALLOWED; opens System Settings on this computer." },
  keepAwakeGet: { route: "here", command: "keep_awake_get", reason: "Not in ALLOWED; reads sleep-prevention setting on this computer." },
  keepAwakeSet: { route: "here", command: "keep_awake_set", reason: "Not in ALLOWED; toggles sleep prevention on this computer." },
  bleSettings: { route: "hidden", command: "ble_settings", reason: "Not in ALLOWED; Bluetooth sensor listening runs on the Hub's computer or a Familiar." },
  bleSetListening: { route: "hidden", command: "ble_set_listening", reason: "Not in ALLOWED; Bluetooth sensor listening is managed on the Hub's computer." },
  bleHeard: { route: "hidden", command: "ble_heard", reason: "Not in ALLOWED; heard Bluetooth sensors belong to the Hub's computer." },
  bleSensorAdd: { route: "hidden", command: "ble_sensor_add", reason: "Not in ALLOWED; pairing Bluetooth sensors belongs on the Hub's computer." },
  bleSensorLinkRadio: { route: "hidden", command: "ble_sensor_link_radio", reason: "Not in ALLOWED; linking Bluetooth radios belongs on the Hub's computer." },
  bleSensorUpdate: { route: "hidden", command: "ble_sensor_update", reason: "Not in ALLOWED; updating Bluetooth sensor config belongs on the Hub's computer." },
  bleSensorForget: { route: "hidden", command: "ble_sensor_forget", reason: "Not in ALLOWED; forgetting Bluetooth sensors belongs on the Hub's computer." },

  // ---- Notifications ----
  notificationsGet: { route: "hidden", command: "notifications_get", reason: "Not in ALLOWED; push/webhook notification channels are configured on the Hub's computer." },
  notificationsSave: { route: "hidden", command: "notifications_save", reason: "Not in ALLOWED; push/webhook notification settings belong on the Hub's computer." },
  notificationsSetSecret: { route: "hidden", command: "notifications_set_secret", reason: "Not in ALLOWED; notification secrets are stored on the Hub's computer." },
  notificationsClearSecret: { route: "hidden", command: "notifications_clear_secret", reason: "Not in ALLOWED; notification secrets are stored on the Hub's computer." },
  notificationsGenerateTopic: { route: "hidden", command: "notifications_generate_topic", reason: "Not in ALLOWED; ntfy topic generation belongs on the Hub's computer." },
  notificationsTest: { route: "hidden", command: "notifications_test", reason: "Not in ALLOWED; sending test push/webhook alerts runs on the Hub's computer." },
  notificationsLog: { route: "hub", command: "notifications_log", reason: "In Hub ALLOWED; reads recent notification delivery log from the Hub." },
  notificationsPhoneInfo: { route: "hub", command: "notifications_phone_info", reason: "In Hub ALLOWED; reads phone notification setup info from the Hub." },

  // ---- Donate & app updates ----
  donateGet: { route: "here", command: "donate_get", reason: "Not in ALLOWED; reads local donation reminder preference on this computer." },
  donateSet: { route: "here", command: "donate_set", reason: "Not in ALLOWED; saves local donation reminder preference on this computer." },
  updateStatus: { route: "here", command: "update_status", reason: "Not in ALLOWED; checks app update status on this computer." },
  updateCheck: { route: "here", command: "update_check", reason: "Not in ALLOWED; checks for a newer SpoolBook app build on this computer." },
  updateSet: { route: "here", command: "update_set", reason: "Not in ALLOWED; saves app update preference on this computer." },
  updateInstall: { route: "here", command: "update_install", reason: "Not in ALLOWED; installs an app update on this computer." },

  // ---- Desktop Hub link management (always local to this computer, never in ALLOWED) ----
  hubLinkStatus: { route: "here", command: "hub_link_status", reason: "Desktop-only local command; reads this computer's Hub connection state." },
  hubLinkCheck: { route: "here", command: "hub_link_check", reason: "Desktop-only local command; checks a pairing link from this computer." },
  hubLinkConnect: { route: "here", command: "hub_link_connect", reason: "Desktop-only local command; pairs this computer with a Hub." },
  hubLinkDisconnect: { route: "here", command: "hub_link_disconnect", reason: "Desktop-only local command; disconnects this computer from its Hub." },
};

export function hubModeFor(member: string): HubModeEntry | undefined {
  return HUB_MODE_API[member];
}

export function hubModeCounts(): Record<HubModeDisposition, number> {
  const counts: Record<HubModeDisposition, number> = { hub: 0, here: 0, hidden: 0 };
  for (const entry of Object.values(HUB_MODE_API)) {
    counts[entry.route] += 1;
  }
  return counts;
}

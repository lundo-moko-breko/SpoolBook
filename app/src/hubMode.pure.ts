/**
 * Pure coverage table for every member on `api` in `app/src/api.ts` when a
 * desktop computer is connected to a SpoolBook Hub (Hub mode).
 *
 * Each member is classified as:
 * - "hub":    goes to the Hub today (backed by `ALLOWED` in
 *             `crates/spoolbook-hub/src/lib.rs` or a Hub HTTP route).
 * - "here":   stays on this computer (local files, pickers, slicers, OS checks,
 *             updates, donate, or managing this computer's Hub connection).
 * - "later":  a connected computer needs this (e.g. managing a headless Hub or
 *             working with its Vault/printers/settings), and the Hub doesn't
 *             offer it yet.
 * - "hidden": makes no sense on a connected desktop computer (phone-browser
 *             pairing helpers, revealing files in the Hub's file manager,
 *             local filesystem paths on the Hub, or hosting a Hub here).
 *
 * This file is a pure lookup table; nothing on screen is hidden yet.
 */

export type HubModeDisposition = "hub" | "here" | "later" | "hidden";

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
  libraryMoveCheck: { route: "hidden", command: "library_move_check", reason: "The library is moved on the computer it's on" },
  libraryMoveStart: { route: "hidden", command: "library_move_start", reason: "The library is moved on the computer it's on" },
  libraryMoveStatus: { route: "hidden", command: "library_move_status", reason: "The library is moved on the computer it's on" },
  libraryMoveStop: { route: "hidden", command: "library_move_stop", reason: "The library is moved on the computer it's on" },
  backgroundHubStatus: { route: "hidden", command: "background_hub_status", reason: "The background Hub is set up on the Hub's computer" },
  backgroundHubInstall: { route: "hidden", command: "background_hub_install", reason: "The background Hub is set up on the Hub's computer" },
  backgroundHubRestart: { route: "hidden", command: "background_hub_restart", reason: "The background Hub is set up on the Hub's computer" },
  backgroundHubRemove: { route: "hidden", command: "background_hub_remove", reason: "The background Hub is set up on the Hub's computer" },
  hubCertStatus: { route: "hidden", command: "hub_cert_status", reason: "Certificates are managed on the Hub's computer" },
  hubCertCheck: { route: "hidden", command: "hub_cert_check", reason: "Certificates are managed on the Hub's computer" },
  hubCertSet: { route: "hidden", command: "hub_cert_set", reason: "Certificates are managed on the Hub's computer" },
  hubCertRemove: { route: "hidden", command: "hub_cert_remove", reason: "Certificates are managed on the Hub's computer" },
  backgroundHubQuit: { route: "hidden", command: "background_hub_quit", reason: "The background Hub is set up on the Hub's computer" },
  libraryLook: { route: "here", command: "library_look", reason: "Desktop-only local command; checks whether a chosen folder is readable, empty, or already holds a library." },
  setLibrary: { route: "hidden", command: "set_library", reason: "Local library folder path on a folder-mode computer; not applicable in Hub mode." },
  renameLibrary: { route: "hidden", command: "rename_library", reason: "Renaming the library stays on the Hub's computer." },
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
  homebridgeStatus: { route: "later", command: "homebridge_status", reason: "Not in ALLOWED yet; headless Hub setup will manage Homebridge from a connected computer." },
  homebridgeConnect: { route: "later", command: "homebridge_connect", reason: "Not in ALLOWED yet; headless Hub setup will configure Homebridge remotely." },
  homebridgeDisconnect: { route: "later", command: "homebridge_disconnect", reason: "Not in ALLOWED yet; headless Hub setup will disconnect Homebridge remotely." },
  sensorList: { route: "later", command: "sensor_list", reason: "Not in ALLOWED yet; needed from a connected computer to manage Hub sensors." },
  sensorReadings: { route: "hub", command: "sensor_readings", reason: "In Hub ALLOWED; reads live and historical sensor values from the Hub." },
  sensorRelinkCandidates: { route: "later", command: "sensor_relink_candidates", reason: "Not in ALLOWED yet; needed to relink Hub sensors from a connected computer." },
  sensorRelinkConfirm: { route: "later", command: "sensor_relink_confirm", reason: "Not in ALLOWED yet; needed to confirm Hub sensor relinks remotely." },
  familiarList: { route: "later", command: "familiar_list", reason: "Not in ALLOWED yet; needed to view Familiars from a connected computer." },
  familiarForget: { route: "later", command: "familiar_forget", reason: "Not in ALLOWED yet; needed to forget a Familiar on a headless Hub." },
  sensorError: { route: "later", command: "sensor_error", reason: "Not in ALLOWED yet; needed to inspect Hub sensor errors from a connected computer." },

  // ---- Live printers & monitor ----
  printersLive: { route: "hub", command: "printers_live", reason: "In Hub ALLOWED; streams live printer state from the Hub." },
  printerLight: { route: "hub", command: "printer_light", reason: "In Hub ALLOWED; toggles a printer's light through the Hub." },
  printerTrend: { route: "hub", command: "printer_trend", reason: "In Hub ALLOWED; reads printer temperature trend from the Hub." },
  printerFan: { route: "hub", command: "printer_fan", reason: "In Hub ALLOWED; adjusts a printer fan through the Hub." },
  printerDry: { route: "hub", command: "printer_dry", reason: "In Hub ALLOWED; starts or stops filament drying through the Hub." },
  printerJob: { route: "hub", command: "printer_job", reason: "In Hub ALLOWED; pauses, resumes, or stops a print through the Hub." },
  printerCamera: { route: "hub", command: "printer_camera", reason: "In Hub ALLOWED; fetches a live camera frame from the Hub." },
  cameraHealth: { route: "hub", command: "printer_camera_health", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  printerBedCleared: { route: "hub", command: "printer_bed_cleared", reason: "In Hub ALLOWED; one note for every device." },
  plateWatch: { route: "hub", command: "printer_plate_watch", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  printerWatchInfo: { route: "hub", command: "printer_watch_info", reason: "In Hub ALLOWED; returns per-printer camera watch info from the Hub." },
  printerThumbnail: { route: "hub", command: "printer_thumbnail", reason: "In Hub ALLOWED; fetches the active job's thumbnail from the Hub." },
  printerHistory: { route: "hub", command: "printer_history", reason: "In Hub ALLOWED; reads recent printer job history from the Hub." },
  printerPrintInfo: { route: "hub", command: "printer_print_info", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  printerPrintStart: { route: "hub", command: "printer_print_start", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  printerTest: { route: "later", command: "printer_test", reason: "Not in ALLOWED yet; testing LAN printer connections from a headless Hub." },
  testerCheck: { route: "here", command: "tester_check", reason: "Not in ALLOWED; asks a printer on this computer's own network." },
  testerSend: { route: "here", command: "tester_send", reason: "Not in ALLOWED; sends a report this person looked over, from this computer." },
  testerReports: { route: "here", command: "tester_reports", reason: "Not in ALLOWED; the reports sent from this computer." },
  testerRemove: { route: "here", command: "tester_remove", reason: "Not in ALLOWED; deletes a report sent from this computer." },
  printerBambuTest: { route: "later", command: "printer_bambu_test", reason: "Not in ALLOWED yet; testing Bambu LAN access from a headless Hub." },
  printerBambuCode: { route: "later", command: "printer_bambu_code", reason: "Not in ALLOWED yet; storing Bambu LAN access codes on a headless Hub." },
  printerBambuHasCode: { route: "later", command: "printer_bambu_has_code", reason: "Not in ALLOWED yet; checking stored Bambu LAN codes on a headless Hub." },
  printerQueue: { route: "hub", command: "printer_queue", reason: "In Hub ALLOWED; reads the printer's job queue from the Hub." },
  queueStart: { route: "hub", command: "printer_queue_start", reason: "In Hub ALLOWED; starts a queued print through the Hub." },
  queueSave: { route: "hub", command: "printer_queue_save", reason: "In Hub ALLOWED; updates the printer's queue on the Hub." },
  queueRemove: { route: "hub", command: "printer_queue_remove", reason: "In Hub ALLOWED; removes a queued job on the Hub." },
  queueAdd: { route: "hub", command: "printer_queue_add", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  printerLanes: { route: "hub", command: "printer_lanes", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  watchFolder: { route: "hidden", command: "printer_watch_folder", reason: "Local watch folder path on the Hub's computer." },
  setWatchFolder: { route: "hidden", command: "printer_set_watch_folder", reason: "Local watch folder path on the Hub's computer." },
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
  mediaTimelapseAnalyse: { route: "hub", command: "media_timelapse_analyse", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  mediaTimelapseExport: { route: "hub", command: "media_timelapse_export", reason: "In Hub ALLOWED; the Hub makes the video." },
  mediaExportStatus: { route: "hub", command: "media_export_status", reason: "In Hub ALLOWED; how far the Hub is with a video." },
  mediaExportCancel: { route: "hub", command: "media_export_cancel", reason: "In Hub ALLOWED; stops a video the Hub is making." },
  mediaVideoStream: { route: "later", reason: "The Hub's video address; a connected computer needs a local address that adds its key and checks the Hub's certificate." },
  mediaVideoBlob: { route: "later", command: "media_video_data", reason: "Reads the video from this computer's library; a connected computer gets it from the Hub." },
  mediaVideo: { route: "hub", command: "media_video", reason: "In Hub ALLOWED; fetches timelapse video info from the Hub." },
  mediaReveal: { route: "hidden", command: "media_reveal", reason: "Reveals a file in the Hub computer's local file manager; makes no sense remotely." },
  mediaSaveCopy: { route: "hidden", command: "media_save_copy", reason: "Copies a local media file on the Hub's disk; connected computers use downloadMedia." },
  mediaDownloadToken: { route: "hub", command: "media_download_token", reason: "In Hub ALLOWED; mints a short-lived Hub media download token." },
  downloadMedia: { route: "here", reason: "Saves a copy of media onto this computer (uses mediaDownloadToken or native save dialog)." },
  mediaTimelapseTrim: { route: "hub", command: "media_timelapse_trim", reason: "In Hub ALLOWED; trims a timelapse on the Hub." },
  mediaDelete: { route: "hub", command: "media_delete", reason: "In Hub ALLOWED; moves a media item to the Hub's Trash." },
  mediaVideoDownloadUrl: { route: "hub", reason: "Builds a Hub HTTP video stream/download URL." },
  mediaTimelapseLive: { route: "hub", command: "media_timelapse_live", reason: "In Hub ALLOWED; reads live timelapse recording state from the Hub." },
  mediaTimelapseControl: { route: "hub", command: "media_timelapse_control", reason: "In Hub ALLOWED; starts or stops live timelapse recording on the Hub." },

  // ---- Trash ----
  trashList: { route: "later", command: "trash_list", reason: "Not in ALLOWED yet; listing library Trash from a connected computer." },
  trashRestore: { route: "later", command: "trash_restore", reason: "Not in ALLOWED yet; restoring from library Trash from a connected computer." },
  trashDelete: { route: "later", command: "trash_delete", reason: "Not in ALLOWED yet; permanent Trash deletion waits for Hub permissions." },
  trashEmpty: { route: "later", command: "trash_empty", reason: "Not in ALLOWED yet; emptying library Trash waits for Hub permissions." },

  // ---- Vault & models ----
  vaultStore: { route: "hub", command: "vault_store", reason: "In Hub ALLOWED; reads the Hub's Vault store status." },
  vaultStoreSet: { route: "hidden", command: "vault_store_set", reason: "Local Vault storage folder path on the Hub's computer." },
  vaultStoreSetPath: { route: "hidden", command: "vault_store_set_path", reason: "Local Vault storage folder path on the Hub's computer." },
  vaultStoreCheck: { route: "hidden", command: "vault_store_check", reason: "Inspects a local Vault folder path on the Hub's computer." },
  vaultList: { route: "hub", command: "list_records", reason: "Delegates to list_records (kind: artifact), which is in Hub ALLOWED." },
  vaultNew: { route: "hub", command: "vault_new", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  vaultInspect: { route: "hub", command: "vault_inspect", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  vaultAdd: { route: "hub", command: "vault_add", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  vaultRevision: { route: "hub", command: "vault_revision", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
  vaultUpdate: { route: "hub", command: "vault_update", reason: "In Hub ALLOWED; updates Vault artifact metadata on the Hub." },
  vaultImage: { route: "hub", command: "vault_image", reason: "In Hub ALLOWED; fetches a Vault artifact image from the Hub." },
  vaultOpen: { route: "here", command: "hub_copy_open", reason: "Fetches the file from the Hub and opens it in a slicer on this computer. Showing the model's folder stays on the Hub's computer." },
  vaultRefresh: { route: "hidden", command: "vault_refresh", reason: "Rescans a local Vault folder path on the Hub's disk." },
  vaultLocate: { route: "hidden", command: "vault_locate", reason: "Relocates a moved local Vault folder path on the Hub's disk." },
  vaultFileLocate: { route: "hidden", command: "vault_file_locate", reason: "Relocates a moved linked file on the Hub's disk." },
  vaultCopyIn: { route: "hidden", command: "vault_copy_in", reason: "Copies linked files or folders into the model store on the Hub's disk." },
  vaultRemove: { route: "later", command: "vault_remove", reason: "Not in ALLOWED yet; removing a Vault model from a connected computer." },
  vaultModelTrash: { route: "hub", command: "vault_model_trash", reason: "Moves a Vault model to the model store's Trash on the Hub (paired devices)." },
  vaultFound: { route: "hub", command: "vault_found", reason: "In Hub ALLOWED; lists discovered Vault files from the Hub." },
  vaultMakeProject: { route: "hub", command: "vault_make_project", reason: "In Hub ALLOWED; generates a 3MF project on the Hub." },
  portalSites: { route: "here", command: "portal_sites", reason: "Not in ALLOWED; lists model portal windows on this computer." },
  portalOpen: { route: "here", command: "portal_open", reason: "Not in ALLOWED; opens a model site browser window on this computer." },
  portalGo: { route: "here", command: "portal_go", reason: "Not in ALLOWED; navigates a model site browser window on this computer." },
  vaultWatchers: { route: "hub", command: "vault_watchers", reason: "In Hub ALLOWED; lists Vault watchers running on the Hub." },
  vaultWatcherSave: { route: "hidden", command: "vault_watcher_save", reason: "The watched folder is on the Hub's computer; set it up there." },
  vaultWatcherDelete: { route: "hidden", command: "vault_watcher_delete", reason: "Watched folders are changed on the Hub's computer." },
  vaultWatcherPause: { route: "hub", command: "vault_watcher_pause", reason: "In Hub ALLOWED; pauses or resumes a Vault watcher on the Hub." },
  vaultWatcherRun: { route: "hub", command: "vault_watcher_run", reason: "In Hub ALLOWED; runs a Vault watcher on the Hub." },
  vaultWatcherTakeover: { route: "hidden", command: "vault_watcher_takeover", reason: "The watched folder is on the Hub's computer; set it up there." },
  vaultWatcherRetry: { route: "hub", command: "vault_watcher_retry", reason: "In Hub ALLOWED; retries a failed Vault watcher item on the Hub." },
  vaultWatcherDry: { route: "hidden", command: "vault_watcher_dry", reason: "Reads a folder on the Hub's computer; set it up there." },
  vaultWatcherName: { route: "hub", command: "vault_watcher_name", reason: "In Hub ALLOWED; previews a Vault watcher naming template on the Hub." },
  vaultReviewCount: { route: "hub", command: "vault_review_count", reason: "In Hub ALLOWED; counts Vault items waiting for incoming review on the Hub." },
  vaultRestore: { route: "later", command: "vault_restore", reason: "Not in ALLOWED yet; restoring a Vault model from a connected computer." },
  vaultWork: { route: "hub", command: "vault_work", reason: "In Hub ALLOWED; lists Vault working copies on the Hub." },
  vaultWorkKeep: { route: "hub", command: "vault_work_keep", reason: "In Hub ALLOWED; promotes a Vault working copy on the Hub." },
  vaultWorkOverwrite: { route: "later", command: "vault_work_overwrite", reason: "Not in ALLOWED yet; promoting a working copy over a revision from a connected computer." },
  vaultAddFiles: { route: "hub", command: "vault_add_files", reason: "For joined computers only: this computer sends the file to the Hub first (FILE_COMMANDS)." },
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
  vaultWorkDiscard: { route: "here", command: "hub_copy_discard", reason: "Throws away a working copy on this computer; those on the Hub stay for the Hub's computer." },
  vaultWorkOpen: { route: "here", command: "hub_copy_again", reason: "Opens or shows a working copy on this computer; one on the Hub is fetched first." },
  vaultUnsent: { route: "here", command: "hub_copy_unsent", reason: "Lists changed working copies on this computer that aren't a revision yet." },
  vaultDrafts: { route: "hub", command: "vault_drafts", reason: "For joined computers only: the Hub's backups of working copies open on other computers." },
  vaultDraftKeep: { route: "hub", command: "vault_draft_keep", reason: "For joined computers only: makes such a backup a revision." },
  vaultDraftDiscard: { route: "later", command: "vault_draft_discard", reason: "Another computer's backup is thrown away on the Hub's computer." },
  vaultPath: { route: "hidden", command: "vault_path", reason: "Resolves a local filesystem path on the Hub's disk." },
  vaultMesh: { route: "hub", command: "vault_mesh", reason: "In Hub ALLOWED; streams a 3D mesh from the Hub for preview." },
  vaultProjectView: { route: "hub", command: "vault_project_view", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  vaultProjectMesh: { route: "hub", command: "vault_project_mesh", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  vaultPartThumb: { route: "hub", command: "vault_part_thumb", reason: "In Hub ALLOWED; fetches a part thumbnail from the Hub." },
  vaultPartsProject: { route: "hub", command: "vault_parts_project", reason: "In Hub ALLOWED; builds a project from selected Vault parts on the Hub." },
  hubCopyFit: { route: "here", command: "hub_copy_fit", reason: "Fetches a kept .3mf from the Hub and reserves a local output path in this computer's working copies for Fit to a printer." },
  hubPartsFit: { route: "here", command: "hub_parts_fit", reason: "Builds a loose-parts .3mf on the Hub, fetches it into this computer's local work folder, and reserves a local output path for New project for a printer." },
  vaultStepRebuild: { route: "hub", command: "vault_step_rebuild", reason: "In Hub ALLOWED; rebuilds a STEP preview mesh on the Hub." },
  vaultRecentProjects: { route: "here", command: "vault_recent_projects", reason: "Not in ALLOWED; lists recent slicer project files on this computer." },

  // ---- Local file & folder pickers ----
  pickModel: { route: "here", reason: "Opens a native file picker on this computer." },
  pickModels: { route: "here", reason: "Opens a native multi-file picker for Vault models on this computer." },
  pickFiles: { route: "here", reason: "Opens a native multi-file picker on this computer." },
  pickPartFile: { route: "here", reason: "Opens a native file picker to locate a moved linked part on this computer." },
  pickAnyFolder: { route: "here", reason: "Opens a native folder picker on this computer." },
  pickSliced: { route: "here", reason: "Opens a native sliced-file picker on this computer." },
  pick3mf: { route: "here", reason: "Opens a native 3MF file picker on this computer." },
  pickFile: { route: "here", reason: "Opens a native file picker on this computer." },
  pickFolder: { route: "here", reason: "Opens a native folder picker on this computer." },

  // ---- Network discovery ----
  networkSettings: { route: "hub", command: "network_settings", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  networkSettingsSave: { route: "hidden", command: "network_settings_save", reason: "Finding printers is set up on the Hub's computer" },
  networkScan: { route: "hub", command: "network_scan", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },
  networkFinds: { route: "hub", command: "network_finds", reason: "The Hub answers this for joined computers only (COMPUTER_ALLOWED)." },

  // ---- Hub server hosting (this computer acting AS a Hub) ----
  hubStatus: { route: "hidden", command: "hub_status", reason: "This computer is a Hub client, not hosting its own Hub." },
  hubSetEnabled: { route: "hidden", command: "hub_set_enabled", reason: "Starting/stopping a Hub server only applies in folder mode." },
  hubPairing: { route: "hidden", command: "hub_pair", reason: "Creating pairing links for a local Hub only applies when hosting a Hub." },
  hubRevoke: { route: "hidden", command: "hub_revoke", reason: "Revoking devices on a local Hub only applies when hosting a Hub." },
  hubSetOtherAddresses: { route: "hidden", command: "hub_set_other_addresses", reason: "Local Hub network addresses only apply when hosting a Hub." },
  hubWallLink: { route: "hidden", command: "hub_wall_link", reason: "Local Hub camera wall links only apply when hosting a Hub." },
  hubSlicerKey: { route: "hidden", command: "hub_slicer_key", reason: "Local Hub slicer bridge keys only apply when hosting a Hub." },
  hubSlicerUrls: { route: "hidden", command: "hub_slicer_urls", reason: "Local Hub slicer bridge URLs only apply when hosting a Hub." },
  hubPorts: { route: "hidden", command: "hub_ports", reason: "Port settings only apply on the computer running the Hub." },
  hubPortsCheck: { route: "hidden", command: "hub_ports_check", reason: "Port availability checks only apply on the computer running the Hub." },
  hubPortsSet: { route: "hidden", command: "hub_ports_set", reason: "Changing Hub or slicer bridge ports only applies on the computer running the Hub." },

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
  slicerCompareProject: { route: "here", command: "slicer_compare_project", reason: "Compares a local 3MF project with this computer's slicer presets (also in ALLOWED)." },
  projectRead: { route: "here", command: "project_read", reason: "Reads a local 3MF project on this computer (also in ALLOWED for Hub files)." },
  projectFileView: { route: "here", command: "project_file_view", reason: "Reads the plates of a local 3MF project on this computer for the preview; not in ALLOWED." },
  projectFileMesh: { route: "here", command: "project_file_mesh", reason: "Reads one object of a local 3MF project on this computer for the preview; not in ALLOWED." },
  calibrationProject: { route: "here", command: "calibration_project", reason: "Not in ALLOWED; generates a calibration 3MF on this computer." },
  slicerAccounts: { route: "here", command: "slicer_accounts", reason: "Reads local slicer account folders on this computer (also in ALLOWED)." },
  slicerBases: { route: "here", command: "slicer_bases", reason: "Not in ALLOWED; reads base preset profiles from this computer's local slicers." },
  presetCastPlan: { route: "here", command: "preset_cast_plan", reason: "Not in ALLOWED; plans preset writes into this computer's local slicers." },
  presetCast: { route: "here", command: "preset_cast", reason: "Not in ALLOWED; writes presets into this computer's local slicers." },
  slicerConnections: { route: "here", command: "slicer_connections", reason: "Reads local slicer printer connections on this computer (also in ALLOWED)." },

  // ---- Log forwarding / SIEM ----
  forwardGet: { route: "later", command: "forward_get", reason: "Not in ALLOWED yet; headless Hub setup will view syslog/SIEM forwarding remotely." },
  forwardSet: { route: "later", command: "forward_set", reason: "Not in ALLOWED yet; headless Hub setup will configure syslog/SIEM targets remotely." },
  forwardStatus: { route: "later", command: "forward_status", reason: "Not in ALLOWED yet; headless Hub setup will check syslog/SIEM delivery status remotely." },
  forwardSetClientIdentity: { route: "later", command: "forward_set_client_identity", reason: "Not in ALLOWED yet; headless Hub setup will set syslog/SIEM client certs remotely." },
  forwardClearClientIdentity: { route: "later", command: "forward_clear_client_identity", reason: "Not in ALLOWED yet; headless Hub setup will clear syslog/SIEM client certs remotely." },
  forwardTest: { route: "later", command: "forward_test", reason: "Not in ALLOWED yet; headless Hub setup will send test syslog/SIEM events remotely." },

  // ---- This computer (OS permissions, power, BLE, updates, donate) ----
  osPermissions: { route: "here", command: "os_permissions", reason: "Not in ALLOWED; checks OS permissions on this computer." },
  osOpenSettings: { route: "here", command: "os_open_settings", reason: "Not in ALLOWED; opens System Settings on this computer." },
  keepAwakeGet: { route: "here", command: "keep_awake_get", reason: "Not in ALLOWED; reads sleep-prevention setting on this computer." },
  keepAwakeSet: { route: "here", command: "keep_awake_set", reason: "Not in ALLOWED; toggles sleep prevention on this computer." },
  bleSettings: { route: "later", command: "ble_settings", reason: "Not in ALLOWED yet; headless Hub setup will manage Bluetooth sensor listening remotely." },
  bleSetListening: { route: "later", command: "ble_set_listening", reason: "Not in ALLOWED yet; headless Hub setup will toggle Bluetooth sensor listening remotely." },
  bleHeard: { route: "later", command: "ble_heard", reason: "Not in ALLOWED yet; headless Hub setup will view heard Bluetooth sensors remotely." },
  bleSensorAdd: { route: "later", command: "ble_sensor_add", reason: "Not in ALLOWED yet; headless Hub setup will add Bluetooth sensors remotely." },
  bleSensorLinkRadio: { route: "later", command: "ble_sensor_link_radio", reason: "Not in ALLOWED yet; headless Hub setup will link Bluetooth radios remotely." },
  bleSensorUpdate: { route: "later", command: "ble_sensor_update", reason: "Not in ALLOWED yet; headless Hub setup will update Bluetooth sensors remotely." },
  bleSensorForget: { route: "later", command: "ble_sensor_forget", reason: "Not in ALLOWED yet; headless Hub setup will forget Bluetooth sensors remotely." },

  // ---- Notifications ----
  notificationsGet: { route: "later", command: "notifications_get", reason: "Not in ALLOWED yet; headless Hub setup will read notification settings remotely." },
  notificationsSave: { route: "later", command: "notifications_save", reason: "Not in ALLOWED yet; headless Hub setup will save notification settings remotely." },
  notificationsSetSecret: { route: "later", command: "notifications_set_secret", reason: "Not in ALLOWED yet; headless Hub setup will set notification secrets remotely." },
  notificationsClearSecret: { route: "later", command: "notifications_clear_secret", reason: "Not in ALLOWED yet; headless Hub setup will clear notification secrets remotely." },
  notificationsGenerateTopic: { route: "later", command: "notifications_generate_topic", reason: "Not in ALLOWED yet; headless Hub setup will generate ntfy topics remotely." },
  notificationsTest: { route: "later", command: "notifications_test", reason: "Not in ALLOWED yet; headless Hub setup will test push/webhook alerts remotely." },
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
  hubLinkFolders: { route: "here", command: "hub_link_folders", reason: "Desktop-only local command; saves optional direct Library, Vault, or cache folder paths on this computer." },
};

export function hubModeFor(member: string): HubModeEntry | undefined {
  return HUB_MODE_API[member];
}

export function hubModeCounts(): Record<HubModeDisposition, number> {
  const counts: Record<HubModeDisposition, number> = { hub: 0, here: 0, later: 0, hidden: 0 };
  for (const entry of Object.values(HUB_MODE_API)) {
    counts[entry.route] += 1;
  }
  return counts;
}

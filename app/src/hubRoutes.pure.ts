/**
 * Where a command goes on a computer that gets its library from a Hub. The
 * reasons are in `hubMode.pure.ts`, which a test keeps in step with this; that
 * table is for people and stays out of the app.
 */

/** Answered by the Hub. */
const HUB = new Set([
  "delete_record", "get_status", "list_records", "load_printers", "load_reagents_cmd", "media_delete",
  "media_download_token", "media_export_cancel", "media_export_status", "media_for_model", "media_for_print",
  "media_list", "media_picture", "media_snapshot", "media_timelapse", "media_timelapse_control",
  "media_timelapse_export", "media_timelapse_live", "media_timelapse_trim", "media_video", "notifications_log",
  "notifications_phone_info", "printer_bed_cleared", "printer_camera", "printer_dry", "printer_fan", "printer_history", "printer_job",
  "printer_light", "printer_queue", "printer_queue_remove", "printer_queue_save", "printer_queue_start",
  "printer_thumbnail", "printer_trend", "printer_watch_info", "printers_live", "read_label", "rescan_library",
  "save_record", "save_records", "sensor_readings", "vault_file_delete", "vault_file_edit", "vault_found",
  "vault_image", "vault_make_project", "vault_mesh", "vault_part_thumb", "vault_parts_project",
  "vault_project_sheet", "vault_review_count", "vault_slice_cancel", "vault_slice_current", "vault_slice_slicers",
  "vault_slice_start", "vault_slice_status", "vault_sliced_info", "vault_sliced_keep", "vault_sliced_match",
  "vault_sliced_piece", "vault_sliced_queue", "vault_step_rebuild", "vault_store", "vault_trash",
  "vault_trash_restore", "vault_update", "vault_watcher_delete", "vault_watcher_dry", "vault_watcher_name",
  "vault_watcher_pause", "vault_watcher_retry", "vault_watcher_run", "vault_watcher_save", "vault_watcher_takeover",
  "vault_watchers", "vault_work", "vault_work_keep", "watch_feedback", "watch_frame", "watch_plate",
  "watch_plate_check", "watch_plate_save", "watch_printer", "watch_settings", "watch_status", "watch_test",
  "watch_test_result",
  // Only for a joined computer, not for phones (COMPUTER_ALLOWED in the Hub).
  "network_settings", "network_scan", "network_finds", "printer_camera_health", "printer_plate_watch", "printer_lanes", "vault_project_view",
  "vault_project_mesh", "media_timelapse_analyse", "vault_new", "vault_drafts", "vault_draft_keep", "vault_draft_drop",
  // These take a file, which goes to the Hub first.
  "vault_inspect", "vault_add", "vault_revision", "vault_add_files", "vault_draft_save", "printer_print_info", "printer_print_start",
  "printer_queue_add",
]);

/** About this computer itself: its slicers, permissions, updates and its connection to the Hub. */
const HERE = new Set([
  "calibration_project", "donate_get", "donate_set", "filament_preset_detail", "filament_presets",
  "filament_presets_cast", "hub_copy_again", "hub_copy_discard", "hub_copy_fit", "hub_copy_list", "hub_copy_open", "hub_copy_path", "hub_copy_unsent", "hub_link_check", "hub_link_connect", "hub_link_disconnect", "hub_link_folders",
  "hub_link_joined", "hub_link_status", "keep_awake_get", "keep_awake_set", "library_look", "os_open_settings",
  "os_permissions", "portal_go", "portal_open", "portal_sites", "preset_cast", "preset_cast_plan", "preset_pull",
  "presets_scan", "project_file_mesh", "project_file_view", "project_read", "recipe_presets", "recipe_presets_cast", "save_file", "slicer_accounts",
  "slicer_added", "slicer_bases", "slicer_compare_project", "slicer_connections", "slicer_list", "slicer_open", "slicer_open_project",
  "slicer_put_back", "slicer_set_path", "slicer_set_switches", "slicer_standards", "slicer_take_out",
  "standard_pair", "tester_check", "tester_remove", "tester_reports", "tester_send", "update_check", "update_install", "update_set", "update_status", "vault_recent_projects",
]);

export type HubRoute = "hub" | "here" | "refused";

/** A command nobody listed is refused: it must never reach a library that isn't open. */
export const hubRoute = (cmd: string): HubRoute => (HUB.has(cmd) ? "hub" : HERE.has(cmd) ? "here" : "refused");

export const NOT_WHILE_JOINED = "This can't be done from a computer connected to a Hub yet. Do it on the Hub's computer.";

export const JOINED_PARTS_FIT_REASON = "Make a .3mf project first on a joined computer, or fit from parts on the Hub's computer.";

export type FitProjectRoute = "hub_copy_fit" | "vault_parts_project" | "blocked";

/** How FitToPrinter prepares source and output paths on this computer. */
export const fitProjectRoute = (joined: boolean, hasFrom: boolean): FitProjectRoute =>
  !joined ? "vault_parts_project" : hasFrom ? "hub_copy_fit" : "blocked";

export const WATCHERS_HUB_ONLY_NOTE = "Change these on the Hub's computer.";

/** Whether this device can open Watchers, change them, or remove a model from the Vault. */
export function vaultAccess(env: {
  inHub: boolean;
  inDemo: boolean;
  joined: boolean;
  wallLink?: boolean;
  bridgePrinter?: boolean;
}): {
  showWatchers: boolean;
  watchersReadOnly: boolean;
  canRemove: boolean;
} {
  const restricted = env.inDemo || Boolean(env.wallLink) || Boolean(env.bridgePrinter);
  return {
    showWatchers: !restricted,
    watchersReadOnly: env.inHub || env.joined,
    canRemove: !env.inHub && !env.inDemo && !env.joined,
  };
}

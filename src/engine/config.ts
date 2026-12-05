// Engine tunables: every default from navigation-engine §19 in one object, so tests and the
// replay harness can override them (`{ ...DEFAULT_CONFIG, APPROACH_M: 200 }`).
// Units are in the names: _S seconds, _M metres, _MPS metres per second, _DEG degrees.

import {
  APPROACH_BACK_M as SHARED_APPROACH_BACK_M,
  ENTRANCE_MATCH_M as SHARED_ENTRANCE_MATCH_M,
  EXIT_LOOKAHEAD_M as SHARED_EXIT_LOOKAHEAD_M,
  EXIT_TIE_M as SHARED_EXIT_TIE_M,
} from '../../shared/exits';

export const DEFAULT_CONFIG = {
  // §3.1 Fix acceptance
  FIX_MAX_AGE_S: 10,
  FIX_MAX_ACCURACY_M: 50,
  FIX_DEGRADED_ACCURACY_M: 100,
  FIX_DEFAULT_ACCURACY_M: 20,
  FIX_LOST_S: 15,
  LOCATION_UNDERGROUND_INTERVAL_S: 5,
  MAX_WALK_SPEED_MPS: 8,
  JUMP_CONFIRM_FIXES: 3,
  // §3.1 / hud-design S12 gpsWait: planning origin. A fix older than PLAN_FIX_MAX_AGE_S is not
  // used to plan (the shell asks for a one-shot fix and shows gpsWait); a cached fix up to
  // PLAN_FIX_CACHED_MAX_S old is used only when the user accepts it on gpsWait after
  // GPS_WAIT_USE_LAST_S.
  PLAN_FIX_MAX_AGE_S: 60,
  PLAN_FIX_CACHED_MAX_S: 300,
  GPS_WAIT_USE_LAST_S: 30,
  // §3.2 Smoothing (Kalman-lite per axis in local metres)
  /** Walking process noise Q (m²/s). */
  KALMAN_Q_M2_PER_S: 2,
  /** σ = max(accuracy, this). */
  KALMAN_MIN_SIGMA_M: 3,
  /** Reset to the raw fix after a gap longer than this (or a confirmed jump). */
  SMOOTH_RESET_S: 10,
  // §3.3 Speed
  WALK_SPEED_DEFAULT_MPS: 1.3,
  WALK_SPEED_MIN_MPS: 0.8,
  WALK_SPEED_MAX_MPS: 1.8,
  SPEED_EMA_ALPHA: 0.3,
  SPEED_DERIVE_MIN_S: 5,
  MOVING_MIN_MPS: 0.5,
  STATIONARY_MAX_MPS: 0.3,
  STATIONARY_HOLD_S: 5,
  PACE_FULL_WEIGHT_S: 60,
  // §4.2 Snapping
  SNAP_LOOKAHEAD_M: 100,
  SNAP_BACKTRACK_PENALTY: 0.5,
  SNAP_BACKTRACK_TOLERANCE_M: 10,
  /** §4.2 walking backwards: progress this far below its peak on 2 consecutive good fixes → "Turn around". */
  TURN_AROUND_DROP_M: 20,
  /** §4.2: still walking backwards this far below the peak → the off-route path (hold + rate limit) reroutes. */
  TURN_AROUND_REROUTE_M: 30,
  /** §6 wrong way: GPS course more than this off the route bearing… */
  WRONG_WAY_DEG: 120,
  /** …for this many metres walked → "Turn around" (no reroute unless off-route). */
  WRONG_WAY_M: 10,
  // §5 Maneuvers
  ANNOUNCE_FAR_M: 200,
  ANNOUNCE_NEAR_M: 50,
  ANNOUNCE_NOW_M: 15,
  ANNOUNCE_NOW_S: 5,
  MANEUVER_PASSED_M: 10,
  MANEUVER_SNAP_MAX_M: 30,
  MERGE_SHORT_M: 15,
  NOISE_BEARING_DEG: 30,
  DERIVE_SIMPLIFY_M: 5,
  // §6 Heading
  HEADING_GPS_MIN_SPEED_MPS: 1.0,
  HEADING_GPS_EXIT_SPEED_MPS: 0.7,
  HEADING_SWITCH_S: 3,
  /** GPS course only from fixes this accurate (§6.1). */
  HEADING_MAX_ACCURACY_M: 25,
  /** Course derived between smoothed positions at least this far apart when the fix has no heading. */
  HEADING_DERIVE_MIN_M: 8,
  HEADING_EMA_ALPHA: 0.3,
  /** A single GPS course jump larger than this is ignored until a second fix agrees. */
  HEADING_JUMP_DEG: 90,
  /** No heading at the start of a leg: the first instruction is a cardinal while progress ≤ this (§6.1 row 3). */
  DEPART_CUE_M: 30,
  /** Phone compass reading is fresh for this long… */
  COMPASS_FRESH_S: 2,
  /** …and usable when its reported accuracy is at most this. */
  COMPASS_MAX_ACCURACY_DEG: 25,
  // §7 Minimap
  MINIMAP_MOVE_PX: 4,
  MINIMAP_HEADING_DEG: 6,
  MINIMAP_MIN_INTERVAL_S: 3,
  // §8 Off-route and reroute
  OFFROUTE_MIN_M: 25,
  OFFROUTE_HOLD_S: 4,
  OFFROUTE_RETURN_FACTOR: 0.7,
  /** Back within the return band this long → on route again (hysteresis). */
  OFFROUTE_RETURN_S: 2,
  /** Good fixes needed (with OFFROUTE_HOLD_S) to declare off-route. */
  OFFROUTE_MIN_FIXES: 2,
  OFFROUTE_SUPPRESS_START_M: 20,
  OFFROUTE_SUPPRESS_END_M: 30,
  REROUTE_MIN_INTERVAL_S: 15,
  REROUTE_MANUAL_MIN_S: 5,
  REROUTE_TIMEOUT_S: 8,
  /** Error back-off cap: 15 → 30 → 60 s (§8.2). */
  REROUTE_BACKOFF_MAX_S: 60,
  /** A failed reroute's P4 banner `Sin ruta nueva` clears this long after the failure once back on route. */
  REROUTE_FAILED_SHOW_S: 5,
  REPLAN_MIN_INTERVAL_S: 60,
  REPLAN_MAX_PER_JOURNEY: 5,
  REPLAN_WALK_GROWTH_S: 300,
  REPLAN_DELAY_S: 600,
  /** Re-plan options older than this are fetched again when menu item 2 asks for them (hud-design S3: 2 min). */
  REPLAN_RESULT_MAX_AGE_S: 120,
  MAX_WAIT_S: 1200,
  // §9 Station approach
  APPROACH_M: 300,
  APPROACH_EXIT_M: 400,
  ENTRANCE_MATCH_M: SHARED_ENTRANCE_MATCH_M,
  /** §9.2 step 2: the approach side is read from the walk route point this far before its end. */
  APPROACH_BACK_M: SHARED_APPROACH_BACK_M,
  ENTRANCE_REROUTE_M: 30,
  REALTIME_POLL_S: 20,
  REALTIME_POLL_FAST_S: 15,
  REALTIME_FAST_WITHIN_S: 180,
  // §10 Waiting and boarding
  UNDERGROUND_RADIUS_M: 60,
  UNDERGROUND_LOST_S: 15,
  /**
   * §10.1 underground rule without any fix after the last good one (no degraded fix, nothing
   * rejected): only if that last good fix was this close to the door. Silence farther away is a
   * user standing still, not one gone down the stairs.
   */
  UNDERGROUND_DOOR_M: 20,
  STATION_ACCESS_S: 90,
  BOARD_GRACE_S: 30,
  UNDO_BOARD_S: 120,
  /** §10.3 row 3: a good fix this fast… */
  BOARD_MOVING_MIN_MPS: 6,
  /** …within this distance of the SUBWAY leg's geometry confirms boarding (above-ground stretches). */
  BOARD_MOVING_NEAR_M: 100,
  // §11 On board
  DWELL_S: 20,
  ONBOARD_POLL_S: 60,
  ONBOARD_MAX_CORRECTION_S: 120,
  ONBOARD_STOP_SNAP_M: 150,
  ALIGHT_GRACE_S: 30,
  GET_READY_STOPS: 2,
  // §12 Transfers
  TRANSFER_INDOOR_MAX_M: 250,
  /** §12.3 lower bound of the automatic TRANSFER → WAITING (#24). */
  TRANSFER_MIN_S: 60,
  /**
   * §12.3 / api-contract §7.2: the change time when nothing is known (no walk leg, no TransferInfo
   * row, e.g. /transfers failed underground). Feeds S9 timing and #24.
   */
  TRANSFER_DEFAULT_S: 180,
  TRANSFER_TIME_FACTOR: 1.2,
  // §13 Exit
  EXIT_LOOKAHEAD_M: SHARED_EXIT_LOOKAHEAD_M,
  EXIT_TIE_M: SHARED_EXIT_TIE_M,
  /** §9.2 / §13: an access with a lift within this much extra distance is shown (S10 `Ascensor: …`) or, with the lift preference, chosen. */
  EXIT_LIFT_EXTRA_M: 100,
  EXIT_RADIUS_M: 80,
  EXIT_FIX_ACCURACY_M: 30,
  EXIT_TIMEOUT_S: 180,
  // §14 Only just / run
  ONLY_JUST_BUFFER_S: 60,
  RUN_SPEED_MPS: 2.5,
  RUN_MAX_DISTANCE_M: 600,
  // §15 Arrival
  ARRIVAL_RADIUS_M: 20,
  ARRIVAL_ACCURACY_CAP_M: 40,
  ARRIVAL_END_SLACK_M: 10,
  ARRIVAL_CONFIRM_FIXES: 2,
  ARRIVED_GPS_OFF_S: 30,
  ARRIVED_IDLE_S: 300,
  // §16 Alerts
  ALERTS_POLL_S: 60,
  // §17 / §18 Lifecycle
  SUSPEND_GAP_S: 10,
  RESUME_MAX_AGE_H: 4,
  RESUME_GRACE_S: 3600,
  RESTORE_WAIT_S: 10,
  /** §18.3 a restored ride whose estimated arrival is more than this in the past is over (→ S9/S10, asked). */
  RESUME_RIDE_OVER_S: 300,
  /** Options kept from a /plan answer (READY). */
  MAX_OPTIONS: 3,
};

export type EngineConfig = typeof DEFAULT_CONFIG;

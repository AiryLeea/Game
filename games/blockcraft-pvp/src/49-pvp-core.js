/* Blockcraft PvP — Gunplay Profile (5B).
   49-pvp-core.js
   Loads after dragons/riding modules and before 50-player.js / 80-input.js.
   Enforces pure tactical voxel gunplay:
   - Disables ambient/rideable dragons, jetpack flight, quick-build blueprints and block mining/placing
   - Keeps full movement tech (sprint, crouch, sprint-slide, slide-hop, coyote time, air strafe)
   - Keeps 8 firearms, a separate throwable slot, 5 match modes and bots. */
'use strict';

window.BC_PURE_PVP = true;

(function () {
  // Neutralize dragon spawning & updates while keeping global symbols intact for existing modules
  if (typeof spawnDragons === 'function') {
    window.__origSpawnDragons = spawnDragons;
    spawnDragons = function () {
      if (typeof dragons !== 'undefined' && Array.isArray(dragons)) dragons.length = 0;
    };
  }
  if (typeof updateDragons === 'function') {
    updateDragons = function () {};
  }
  if (BC.api && BC.api.riding) {
    BC.api.riding.canMount = () => false;
    BC.api.riding.mount = () => false;
  }

  BC.on('worldReady', () => {
    // Lock combat mode on and cancel any build/jetpack state
    if (typeof cancelQuickBuild === 'function') cancelQuickBuild();
    if (typeof setCombatMode === 'function' && typeof combatMode !== 'undefined' && !combatMode) {
      setCombatMode(true);
    }
    if (BC.api && BC.api.jetpack) {
      if (typeof BC.api.jetpack.cancelInput === 'function') BC.api.jetpack.cancelInput();
      BC.api.jetpack.toggle = () => false;
    }
    if (typeof jetState !== 'undefined' && jetState) {
      jetState.active = false;
    }
    // Hide jetpack & build touch/HUD widgets permanently
    document.body.classList.add('pure-pvp');
  }, 5);
})();

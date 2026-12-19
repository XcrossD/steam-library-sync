#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { Command } from 'commander';
import QRCode from 'qrcode';
import { createAppContext } from '../core/app.js';
import { startServer } from '../server/index.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({ input, output });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

const program = new Command();
program
  .name('gamesync')
  .description(
    "Sync owned GOG and Epic Games libraries to Steam ('Played on another platform') with CLI, Web UI, cron scheduling, and webhook alerts.",
  )
  .version('0.1.0');

// --- auth ---
const authCmd = program.command('auth').description('Authenticate with Steam, GOG, or Epic Games');

authCmd
  .command('steam')
  .description('Sign in to Steam using QR code (default) or credentials')
  .option('--credentials', 'Use username/password + Steam Guard instead of QR code')
  .action(async (opts: { credentials?: boolean }) => {
    const ctx = createAppContext();
    try {
      if (opts.credentials) {
        const accountName = await promptLine('Steam username: ');
        const password = await promptLine('Steam password: ');
        const started = await ctx.steam.startCredentialsLogin(accountName, password);

        if (started.status.state === 'awaiting_guard') {
          const detail = started.status.guardDetail ? ` (${started.status.guardDetail})` : '';
          const code = await promptLine(`Steam Guard code${detail}: `);
          await ctx.steam.submitGuardCode(started.pendingId, code);
        }

        console.log('Waiting for Steam login confirmation...');
        for (let i = 0; i < 90; i += 1) {
          await sleep(2000);
          const status = ctx.steam.getPendingLoginStatus(started.pendingId);
          if (status.state === 'authenticated') {
            console.log(`Connected Steam account: ${status.accountName} (${status.steamId})`);
            return;
          }
          if (status.state === 'timeout' || status.state === 'error') {
            throw new Error(status.error || `Login failed (${status.state})`);
          }
        }
        throw new Error('Timed out waiting for Steam authentication.');
      }

      const qr = await ctx.steam.startQrLogin();
      console.log('\nScan this QR code with the Steam Mobile App to sign in:\n');
      const terminalQr = await QRCode.toString(qr.qrChallengeUrl, { type: 'terminal', small: true });
      console.log(terminalQr);
      console.log('Waiting for confirmation on your phone...');

      let printedScan = false;
      for (let i = 0; i < 95; i += 1) {
        await sleep(2000);
        const status = ctx.steam.getPendingLoginStatus(qr.pendingId);
        if (status.state === 'scanned' && !printedScan) {
          console.log('QR scanned! Confirm the sign-in in the Steam Mobile App...');
          printedScan = true;
        }
        if (status.state === 'authenticated') {
          console.log(`\nConnected Steam account: ${status.accountName} (${status.steamId})`);
          return;
        }
        if (status.state === 'timeout' || status.state === 'error') {
          throw new Error(status.error || `QR login failed (${status.state})`);
        }
      }
      throw new Error('QR login timed out.');
    } finally {
      ctx.close();
    }
  });

for (const providerId of ['gog', 'epic']) {
  authCmd
    .command(providerId)
    .description(`Sign in to ${providerId.toUpperCase()}`)
    .action(async () => {
      const ctx = createAppContext();
      try {
        const provider = ctx.registry.get(providerId);
        if (!provider) throw new Error(`Provider ${providerId} not registered.`);
        const instructions = provider.getAuthInstructions();
        console.log(`\n=== ${instructions.displayName} Authentication ===`);
        instructions.steps.forEach((step, idx) => console.log(`${idx + 1}. ${step}`));
        console.log(`\nLogin URL:\n${instructions.authUrl}\n`);

        const field = instructions.fields[0];
        const value = await promptLine(`${field.label}: `);
        const result = await provider.completeAuth({ [field.name]: value });
        console.log(`\nConnected ${instructions.displayName}: ${result.accountLabel ?? 'OK'}`);
      } finally {
        ctx.close();
      }
    });
}

// --- sync ---
program
  .command('sync')
  .description('Sync owned GOG and Epic libraries to Steam')
  .option('--dry-run', 'Preview matches and wishlist overlaps without updating Steam')
  .option('--source <source>', 'Source store to sync: all, gog, or epic', 'all')
  .option('--rematch', 'Re-query unmatched and pending-review games against Steam Store')
  .action(async (opts: { dryRun?: boolean; source: string; rematch?: boolean }) => {
    const ctx = createAppContext();
    try {
      let lastStageKey = '';
      const summary = await ctx.engine.runSync({
        dryRun: opts.dryRun,
        source: opts.source,
        rematch: opts.rematch,
        trigger: 'cli',
        onProgress: (p) => {
          const stageKey = `${p.phase}:${p.phaseLabel}`;
          if (stageKey !== lastStageKey) {
            lastStageKey = stageKey;
            console.log(`→ ${p.phaseLabel}${p.total > 0 ? ` (${p.total})` : ''}`);
          } else if (
            p.total > 0 &&
            (p.phase === 'fetching_libraries' ||
              p.phase === 'matching_games' ||
              p.phase === 'syncing_steam') &&
            (p.completed % 25 === 0 || p.completed === p.total)
          ) {
            const eta = p.etaSeconds !== null ? ` • ETA ~${p.etaSeconds}s` : '';
            console.log(`  [${p.percent}%] ${p.completed}/${p.total}${eta}`);
          }
        },
      });

      console.log('\n=== Sync Summary ===');
      console.log(`Mode:             ${summary.dryRun ? 'Dry Run' : 'Live'}`);
      console.log(`Providers:        ${summary.providersChecked.join(', ') || 'none'}`);
      console.log(`Games fetched:    ${summary.gamesFetched}`);
      console.log(`Newly matched:    ${summary.newlyMatched}`);
      if (summary.dryRun) {
        console.log(`Would sync:       ${summary.wouldSync}`);
      } else {
        console.log(`Newly synced:     ${summary.newlySynced}`);
      }
      console.log(`Owned on Steam:   ${summary.ownedOnSteam}`);
      console.log(`Already ignored:  ${summary.alreadyIgnored}`);
      console.log(`Pending review:   ${summary.pendingReview}`);
      console.log(`Unmatched:        ${summary.unmatched}`);

      if (summary.wishlistOverlaps.length > 0) {
        console.log('\n=== Steam Wishlist Overlaps (You Already Own These!) ===');
        for (const w of summary.wishlistOverlaps) {
          console.log(
            `  - ${w.steamName} [${w.provider.toUpperCase()}] (https://store.steampowered.com/app/${w.steamAppId}/)`,
          );
        }
      }

      if (summary.authErrors.length > 0) {
        console.error('\n=== Re-authentication Required ===');
        for (const err of summary.authErrors) {
          console.error(`  - ${err.provider}: ${err.message}`);
        }
        process.exitCode = 1;
      }

      if (summary.errors.length > 0) {
        console.error('\n=== Errors ===');
        for (const err of summary.errors) {
          console.error(`  - ${err}`);
        }
        if (summary.authErrors.length === 0) {
          process.exitCode = 1;
        }
      }
    } finally {
      ctx.close();
    }
  });

// --- status ---
program
  .command('status')
  .description('Show account connection status, library stats, and wishlist overlaps')
  .action(() => {
    const ctx = createAppContext();
    try {
      console.log('=== Connections ===');
      const statuses = [ctx.steam.getStatus(), ...ctx.registry.list().map((p) => p.getStatus())];
      for (const s of statuses) {
        const state = s.connected ? `Connected (${s.accountLabel ?? 'OK'})` : 'Not connected';
        const count = s.gameCount !== undefined ? ` — ${s.gameCount} games` : '';
        console.log(`  ${s.displayName.padEnd(12)}: ${state}${count}`);
      }

      const counts = ctx.db.getStatusCounts();
      console.log('\n=== Library Counts ===');
      console.log(`  Total:           ${counts.total ?? 0}`);
      console.log(`  Synced:          ${counts.synced ?? 0}`);
      console.log(`  Owned on Steam:  ${counts.owned_on_steam ?? 0}`);
      console.log(`  Already ignored: ${counts.already_ignored ?? 0}`);
      console.log(`  Pending review:  ${counts.pending_review ?? 0}`);
      console.log(`  Unmatched:       ${counts.unmatched ?? 0}`);

      const overlaps = ctx.db.getWishlistOverlaps();
      if (overlaps.length > 0) {
        console.log('\n=== Wishlist Overlaps ===');
        for (const w of overlaps) {
          console.log(`  - ${w.steamName} [${w.provider.toUpperCase()}] (AppID ${w.steamAppId})`);
        }
      }
    } finally {
      ctx.close();
    }
  });

// --- review ---
program
  .command('review')
  .description('Interactively review ambiguous Steam Store matches')
  .action(async () => {
    const ctx = createAppContext();
    try {
      const pending = ctx.db.getPendingReviews();
      if (pending.length === 0) {
        console.log('No games pending manual review!');
        return;
      }

      console.log(`Found ${pending.length} game(s) pending review.\n`);
      for (const game of pending) {
        console.log(`\n[${game.provider.toUpperCase()}] ${game.title}`);
        game.candidates.forEach((c, idx) => {
          console.log(
            `  ${idx + 1}) ${c.name} (AppID: ${c.appId}, match: ${Math.round(c.confidence * 100)}%)`,
          );
        });
        console.log('  a) Enter custom Steam AppID');
        console.log('  s) Skip / Not on Steam');
        console.log('  q) Quit review');

        const choice = (await promptLine('Choice: ')).toLowerCase();
        if (choice === 'q') break;
        if (choice === 's') {
          ctx.engine.skipMatch(game.id);
          console.log('  Skipped.');
          continue;
        }
        if (choice === 'a') {
          const rawId = await promptLine('Steam AppID: ');
          const appId = Number.parseInt(rawId, 10);
          if (!Number.isFinite(appId) || appId <= 0) {
            console.log('  Invalid AppID, skipping for now.');
            continue;
          }
          await ctx.engine.approveMatch({ gameId: game.id, steamAppId: appId, syncImmediately: true });
          console.log(`  Approved AppID ${appId}.`);
          continue;
        }

        const idx = Number.parseInt(choice, 10) - 1;
        const picked = game.candidates[idx];
        if (!picked) {
          console.log('  Invalid selection, skipping for now.');
          continue;
        }
        await ctx.engine.approveMatch({
          gameId: game.id,
          steamAppId: picked.appId,
          steamName: picked.name,
          steamImageUrl: picked.imageUrl,
          syncImmediately: true,
        });
        console.log(`  Approved "${picked.name}" (${picked.appId}).`);
      }
    } finally {
      ctx.close();
    }
  });

// --- undo ---
program
  .command('undo <appid>')
  .description('Remove the "Played on another platform" flag from Steam for an AppID')
  .action(async (rawAppId: string) => {
    const appId = Number.parseInt(rawAppId, 10);
    if (!Number.isFinite(appId) || appId <= 0) {
      throw new Error('Please provide a valid numeric Steam AppID.');
    }
    const ctx = createAppContext();
    try {
      const updated = await ctx.engine.undoByAppId(appId);
      console.log(`Removed Steam ignore flag for AppID ${appId} (${updated} local record(s) updated).`);
    } finally {
      ctx.close();
    }
  });

// --- wishlist ---
const wishlistCmd = program.command('wishlist').description('Manage Steam Wishlist overlaps');
wishlistCmd
  .command('remove <appid>')
  .description('Remove a game from your Steam Wishlist by AppID')
  .action(async (rawAppId: string) => {
    const appId = Number.parseInt(rawAppId, 10);
    if (!Number.isFinite(appId) || appId <= 0) {
      throw new Error('Please provide a valid numeric Steam AppID.');
    }
    const ctx = createAppContext();
    try {
      const res = await ctx.engine.removeFromWishlist(appId);
      console.log(
        res.removed
          ? `Removed AppID ${appId} from Steam Wishlist.`
          : `AppID ${appId} was not on Steam Wishlist (removed from local overlap list).`,
      );
    } finally {
      ctx.close();
    }
  });

wishlistCmd
  .command('clean')
  .description('Remove all detected GOG/Epic overlap games from your Steam Wishlist')
  .action(async () => {
    const ctx = createAppContext();
    try {
      const overlaps = ctx.db.getWishlistOverlaps();
      if (overlaps.length === 0) {
        console.log('No Steam Wishlist overlaps found.');
        return;
      }
      console.log(`Removing ${overlaps.length} overlap(s) from Steam Wishlist...`);
      const res = await ctx.engine.removeAllWishlistOverlaps();
      console.log(`Removed: ${res.removed.length}`);
      if (res.failed.length > 0) {
        console.error(`Failed: ${res.failed.length}`);
        for (const f of res.failed) {
          console.error(`  - AppID ${f.appId}: ${f.error}`);
        }
        process.exitCode = 1;
      }
    } finally {
      ctx.close();
    }
  });

// --- notify ---
const notifyCmd = program.command('notify').description('Webhook notification helpers');
notifyCmd
  .command('test')
  .description('Send a test webhook notification')
  .action(async () => {
    const ctx = createAppContext();
    try {
      const result = await ctx.notifier.sendTestNotification();
      if (result.ok) {
        console.log(`Test notification sent successfully (HTTP ${result.statusCode}).`);
      } else {
        console.error(`Failed to send test notification: ${result.error}`);
        process.exitCode = 1;
      }
    } finally {
      ctx.close();
    }
  });

// --- serve ---
program
  .command('serve')
  .description('Start the local Web Dashboard and optional built-in cron scheduler')
  .option('--port <port>', 'Port to listen on')
  .option('--host <host>', 'Host interface to bind to')
  .action(async (opts: { port?: string; host?: string }) => {
    const ctx = createAppContext();
    const port = opts.port ? Number.parseInt(opts.port, 10) : undefined;
    const server = await startServer(ctx, { host: opts.host, port });

    const shutdown = async () => {
      console.log('\nShutting down...');
      await server.close();
      ctx.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

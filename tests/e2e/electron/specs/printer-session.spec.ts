/**
 * @fileoverview Per-printer session: every single-printer check, run in order against
 * one printer and (almost) one app window.
 *
 * Each target descriptor gets one serial describe. The printer (an emulator instance,
 * or a real printer on the hardware track) is created once, the app is launched once
 * with that printer seeded, and the steps below run in sequence in that window. Order
 * matters: every step leaves the printer idle and the window on the dashboard, so the
 * next step starts from a known state.
 *
 *   1. saved-printer auto-connect
 *   2. capability gating: Start Recent / Start Local
 *   3. capability gating: raw G-code (Home Axes) on HTTP-only models   @creator5
 *   4. LED on -> off -> on, read back from the printer's /detail
 *   5. upload with Start Now unchecked, verified out of band
 *   6. material matching dialog rules, then two tools on one slot (emulated AD5X)
 *   7. SFTP round-trip (only registered for SFTP-capable targets)
 *   8. disconnect, then reconnect through network discovery in the same window
 *   9. manual connect form - the one step that needs a second launch (see below)
 *
 * Why step 9 relaunches: after step 1 the profile holds this printer with its check
 * code, and the app prefers the saved code when the form's code is missing. The step
 * exists to prove the form's check code is used directly with no second prompt (the
 * 1.0.5-alpha.9 regression). With a saved code in the profile that assertion would
 * pass even if the form's code were ignored, and the app has no UI to forget a saved
 * printer. So step 9 runs in a second window with an empty profile. That is the only
 * extra launch.
 *
 * Steps run serially: if one fails, the remaining steps for that printer are skipped
 * rather than run against an unknown state.
 */

import { expect, test } from '@playwright/test';
import {
  CheckCodePrompt,
  ConnectChoiceDialog,
  DiscoveryTable,
  dismissConnectedWarningIfPresent,
  ManualConnectDialog,
} from '../pages/connect-dialogs';
import { FileManagerDialog, JobUploaderDialog, MaterialMatchingDialog, stubFileDialog } from '../pages/job-dialogs';
import { MainWindow } from '../pages/main-window';
import { closeFFUI, expectWindowWithSelectorToClose, type LaunchedApp, launchFFUI } from '../support/electron-app';
import { PRINT_FIXTURES, resolveFixture, simplestFixtureFor } from '../support/fixtures';
import { assertNotPrinting } from '../support/printer-client';
import type { PrinterTarget } from '../support/printer-target';
import { describeTrackSkipReason, getTrack, listTargetDescriptors } from '../support/track';

const descriptors = listTargetDescriptors();
const skipReason = describeTrackSkipReason(descriptors);

const LOCAL_JOB_UNAVAILABLE_MESSAGE = 'Local job management is not available on this printer.';

const isCreator5Series = (target: PrinterTarget): boolean =>
  target.manualConnectType === 'creator-5' || target.manualConnectType === 'creator-5-pro';

/**
 * Removes the files the upload steps leave behind.
 *
 * Uploads land on a real printer's filesystem and would otherwise accumulate with
 * every run. Best-effort: a cleanup failure must not mask a test result.
 */
const removeUploadFixtures = async (target: PrinterTarget | undefined): Promise<void> => {
  for (const fixture of [
    PRINT_FIXTURES.ad5xSingleTool,
    PRINT_FIXTURES.ad5xTwoPlaTools,
    PRINT_FIXTURES.adventurer5mSingleColor,
  ]) {
    await target?.removeUploadedFile(fixture.remoteName).catch(() => {
      // File was never uploaded, or the printer has no SFTP - nothing to clean.
    });
  }
};

/** Fails the step if a print started after an upload with Start Now unchecked. */
const expectNotPrinting = async (target: PrinterTarget): Promise<void> => {
  const safety = await assertNotPrinting(target.client);
  if (safety.notes.length > 0) {
    console.warn(safety.notes.join('\n'));
  }
  expect(safety.wasPrinting, `a print started despite Start Now being unchecked: ${safety.notes.join(' ')}`).toBe(
    false
  );
};

test.describe(`printer session (${getTrack()} track)`, () => {
  test.skip(skipReason !== null, skipReason ?? '');

  for (const descriptor of descriptors) {
    test.describe.serial(descriptor.label, () => {
      let target: PrinterTarget;
      let app: LaunchedApp | undefined;
      let mainWindow: MainWindow;

      test.beforeAll(async () => {
        target = await descriptor.create();
        app = await launchFFUI({ seededPrinters: [target.toSeededPrinter()] });
        mainWindow = new MainWindow(app.mainWindow, app.electronApp);
      });

      test.afterAll(async () => {
        if (app) {
          await closeFFUI(app);
          app = undefined;
        }
        await removeUploadFixtures(target);
        await target?.dispose();
      });

      /** The shared window. Steps 1-8 only; step 9 has its own launch. */
      const session = (): LaunchedApp => {
        if (!app) {
          throw new Error('The shared app window is not running');
        }
        return app;
      };

      test('connects automatically to a saved printer', async () => {
        await mainWindow.waitForConnectedPrinters(1);
        await mainWindow.expectDashboardVisible();

        const tabNames = await mainWindow.getTabNames();
        expect(tabNames.join(' ')).toContain(target.toSeededPrinter().Name);

        session().assertNoRendererErrors();
      });

      test('gates local and recent job start by printer capability', async () => {
        await mainWindow.waitForControlsReady();

        const recentButton = session().mainWindow.locator('#btn-start-recent');
        const localButton = session().mainWindow.locator('#btn-start-local');

        if (isCreator5Series(target)) {
          await expect(recentButton, 'recent job start must be disabled on the Creator 5 series').toBeDisabled();
          await expect(localButton, 'local job start must be disabled on the Creator 5 series').toBeDisabled();
          await expect(recentButton).toHaveAttribute('title', `Disabled: ${LOCAL_JOB_UNAVAILABLE_MESSAGE}`);
          await expect(localButton).toHaveAttribute('title', `Disabled: ${LOCAL_JOB_UNAVAILABLE_MESSAGE}`);
        } else if (target.hasMaterialStation) {
          await expect(recentButton, 'recent job start must stay available on the AD5X').toBeEnabled();
          await expect(localButton, 'local job start must be disabled without local file listing').toBeDisabled();
          await expect(localButton).toHaveAttribute('title', `Disabled: ${LOCAL_JOB_UNAVAILABLE_MESSAGE}`);
        } else {
          await expect(recentButton, 'recent job start must stay available on other models').toBeEnabled();
          await expect(localButton, 'local job start must stay available on other models').toBeEnabled();
        }

        session().assertNoRendererErrors();
      });

      test('keeps raw G-code entry points disabled on HTTP-only models', { tag: '@creator5' }, async () => {
        test.skip(!isCreator5Series(target), 'Home Axes gating only applies to HTTP-only Creator 5 models.');

        await mainWindow.waitForControlsReady();

        const homeAxesButton = session().mainWindow.locator('#btn-home-axes');
        await expect(
          homeAxesButton,
          'Home Axes is raw G-code and must stay disabled without a TCP channel'
        ).toBeDisabled();
        await expect(homeAxesButton).toHaveAttribute('title', /Disabled: G-code unavailable/);

        session().assertNoRendererErrors();
      });

      // Every assertion reads lightStatus back from the printer's own /detail endpoint.
      // A button that restyles itself while the command never reaches the printer is
      // exactly the failure this catches. The cycle ends with the LED on, the state a
      // user leaves a printer in.
      test('cycles the LED on, off, and back on', async () => {
        await mainWindow.waitForControlsReady();

        // Start from a known state so the first assertion cannot pass by accident.
        await target.client.setLight('close');
        expect(await target.client.waitForLightStatus('close')).toBe(true);

        await mainWindow.clickLedOn();
        expect(await target.client.waitForLightStatus('open'), 'LED should report open after clicking on').toBe(true);

        await mainWindow.clickLedOff();
        expect(await target.client.waitForLightStatus('close'), 'LED should report close after clicking off').toBe(
          true
        );

        await mainWindow.clickLedOn();
        expect(await target.client.waitForLightStatus('open'), 'LED should report open again').toBe(true);

        session().assertNoRendererErrors();
      });

      // Regression net for the 1.0.5-alpha.10 hotfix: OK in the job uploader threw
      // "isAD5X is not defined" and silently uploaded nothing. The failure was in the
      // confirm handler, so the step confirms the file actually landed on the printer.
      test('uploads a file without starting a print', async () => {
        const fixture = simplestFixtureFor(descriptor.hasMaterialStation);
        const { electronApp } = session();

        try {
          await mainWindow.waitForControlsReady();

          await stubFileDialog(electronApp, resolveFixture(fixture));
          await mainWindow.openJobUploader();

          const uploader = await JobUploaderDialog.waitFor(electronApp);
          await uploader.browseForFile();

          expect(await uploader.getSelectedFileName()).toContain(fixture.fileName);

          // On a material-station printer every 3MF must be mapped to slots first, and
          // the OK button stays disabled until that mapping is confirmed.
          if (descriptor.hasMaterialStation) {
            const materialDialog = await MaterialMatchingDialog.waitFor(electronApp);
            for (let toolId = 0; toolId < fixture.toolCount; toolId += 1) {
              await materialDialog.assignToolToFirstAvailableSlot(toolId);
            }
            await materialDialog.confirm();
          }

          await uploader.ensureStartNowUnchecked();
          expect(await uploader.isConfirmEnabled(), 'OK should be enabled once the job is ready').toBe(true);

          await uploader.confirm();
          await uploader.waitForUploadToComplete(electronApp);

          // The real assertion: the printer has the file. This is what the alpha.9
          // ReferenceError broke while the UI still looked like it had worked.
          expect(
            await target.waitForUploadedFile(fixture.remoteName),
            `${fixture.remoteName} should be present on the printer after upload`
          ).toBe(true);

          await expectNotPrinting(target);

          session().assertNoRendererErrors();
        } finally {
          await removeUploadFixtures(target);
        }
      });

      // Material matching rules:
      // - any 3MF + material-station printer (AD5X / Creator 5) -> dialog appears; it is
      //   not reserved for multi-colour files, because every tool must be bound to a slot
      // - multi-filament file + 5M-series printer -> dialog must NOT appear
      test('shows the material matching dialog only on material-station printers', async () => {
        const fixture = PRINT_FIXTURES.ad5xMultiTool;
        const { electronApp } = session();

        await mainWindow.waitForControlsReady();

        await stubFileDialog(electronApp, resolveFixture(fixture));
        await mainWindow.openJobUploader();

        const uploader = await JobUploaderDialog.waitFor(electronApp);
        await uploader.browseForFile();

        const materialDialog = await MaterialMatchingDialog.findOptional(electronApp, 10_000);

        if (descriptor.hasMaterialStation) {
          expect(materialDialog, 'AD5X / Creator 5 should raise the material matching dialog').not.toBeNull();

          // One requirement row per filament the slicer recorded.
          await expect
            .poll(async () => await materialDialog?.getRequirementCount(), { timeout: 10_000 })
            .toBe(fixture.toolCount);

          await materialDialog?.cancel();
          await expectWindowWithSelectorToClose(electronApp, '#material-mappings');
        } else {
          // 5M-series and legacy printers have no material station, so mapping tools to
          // slots is meaningless and the dialog must never appear.
          expect(materialDialog, '5M-series printers should not raise the material matching dialog').toBeNull();
        }

        // The window stays open for the next step, so close the uploader too.
        if (!uploader.page.isClosed()) {
          await uploader.cancel();
        }
        await expectWindowWithSelectorToClose(electronApp, '#btn-browse');

        session().assertNoRendererErrors();
      });

      // A file can need the same filament for several tools (black, white, black, white
      // from one black and one white spool), so one slot must be mappable to several
      // tools. AD5X on the emulator only: the AD5X takes the mappings with the upload, so
      // the emulator's file list shows the slot each tool was mapped to, and the emulator
      // has a known PLA spool in slot 1 for the two PLA tools of the fixture.
      test('maps two tools to the same material station slot', async () => {
        test.skip(
          getTrack() !== 'emulator' || target.manualConnectType !== 'ad5x',
          'needs the emulated AD5X: mappings sent with the upload and a PLA spool in slot 1'
        );
        const fixture = PRINT_FIXTURES.ad5xTwoPlaTools;
        const sharedSlot = 1;
        const { electronApp } = session();

        try {
          await mainWindow.waitForControlsReady();

          await stubFileDialog(electronApp, resolveFixture(fixture));
          await mainWindow.openJobUploader();

          const uploader = await JobUploaderDialog.waitFor(electronApp);
          await uploader.browseForFile();

          const materialDialog = await MaterialMatchingDialog.waitFor(electronApp);
          await expect
            .poll(async () => await materialDialog.getRequirementCount(), { timeout: 10_000 })
            .toBe(fixture.toolCount);

          await materialDialog.assignToolToSlot(0, sharedSlot);
          // The slot stays selectable after the first mapping and is used again.
          await materialDialog.assignToolToSlot(1, sharedSlot);
          expect(await materialDialog.getSlotMaterialText(sharedSlot)).toBe('PLA · Tool 1, Tool 2');
          // The AD5X has one nozzle, so a shared slot means a full filament change at each
          // change between the tools. The dialog says so but still allows the mapping.
          expect(await materialDialog.getSharedSlotNotice()).toContain(`Tools 1 and 2 use slot ${sharedSlot}.`);
          await materialDialog.confirm();

          await uploader.ensureStartNowUnchecked();
          await uploader.confirm();
          await uploader.waitForUploadToComplete(electronApp);

          expect(
            await target.waitForUploadedFile(fixture.remoteName),
            `${fixture.remoteName} should be present on the printer after upload`
          ).toBe(true);

          // The printer received both mappings, each tool on the shared slot.
          const entry = (await target.client.getGcodeList()).find(
            (file) => file.gcodeFileName === fixture.remoteName
          );
          const toolSlots = (entry?.gcodeToolDatas ?? [])
            .map((tool) => [tool.toolId, tool.slotId])
            .sort((a, b) => a[0] - b[0]);
          expect(toolSlots, 'both tools should be mapped to the shared slot').toEqual([
            [0, sharedSlot],
            [1, sharedSlot],
          ]);

          await expectNotPrinting(target);
          session().assertNoRendererErrors();
        } finally {
          await removeUploadFixtures(target);
        }
      });

      // Hardware only: the emulator runs no SSH server. Registered only for targets that
      // can run it, as the old standalone SFTP spec did. Requires FlashForge-EasySSH
      // provisioning on the printer (root/flashforge). Proves credentials resolve from
      // SSHSettingsService and that listing and delete both route over SFTP.
      if (descriptor.supportsSftp) {
        test('uploads a file, finds it over SFTP, deletes it, and confirms removal', async () => {
          const fixture = simplestFixtureFor(descriptor.hasMaterialStation);
          const { electronApp } = session();

          try {
            await mainWindow.waitForControlsReady();

            await stubFileDialog(electronApp, resolveFixture(fixture));
            await mainWindow.openJobUploader();

            const uploader = await JobUploaderDialog.waitFor(electronApp);
            await uploader.browseForFile();

            if (descriptor.hasMaterialStation) {
              const materialDialog = await MaterialMatchingDialog.waitFor(electronApp);
              for (let toolId = 0; toolId < fixture.toolCount; toolId += 1) {
                await materialDialog.assignToolToFirstAvailableSlot(toolId);
              }
              await materialDialog.confirm();
            }

            await uploader.ensureStartNowUnchecked();
            await uploader.confirm();
            await uploader.waitForUploadToComplete(electronApp);

            expect(
              await target.waitForUploadedFile(fixture.remoteName),
              'file should be on the printer before the SFTP checks begin'
            ).toBe(true);

            await expectNotPrinting(target);

            // The file manager is shortcut-only, and a fresh profile has none pinned.
            await mainWindow.ensureShortcut('file-manager');
            await mainWindow.openShortcut('file-manager');
            const fileManager = await FileManagerDialog.waitFor(electronApp);
            await fileManager.waitForListing();

            expect(
              await fileManager.hasFile(fixture.remoteName),
              `${fixture.remoteName} should be listed by the SFTP file manager`
            ).toBe(true);

            await fileManager.deleteFile(fixture.remoteName);
            await fileManager.refresh();

            expect(
              await fileManager.hasFile(fixture.remoteName),
              `${fixture.remoteName} should be gone from the listing after delete`
            ).toBe(false);

            await fileManager.close();

            // Confirm against the printer itself, not just the dialog's own rendering.
            expect(
              await target.waitForUploadedFile(fixture.remoteName, 5_000),
              'the printer should no longer report the deleted file'
            ).toBe(false);

            session().assertNoRendererErrors();
          } finally {
            await removeUploadFixtures(target);
          }
        });
      }

      test('finds the printer through network discovery and connects', async () => {
        const { electronApp } = session();

        // Close the connection the earlier steps used; the window returns to the
        // empty-state placeholder and the connect flow starts from scratch.
        await mainWindow.disconnectAllPrinters();

        await mainWindow.openConnectFlow();
        const connectChoice = await ConnectChoiceDialog.waitFor(electronApp);
        await connectChoice.chooseScanNetwork();

        const discoveryTable = await DiscoveryTable.waitFor(electronApp);
        // Match on serial: it is the only identity that survives a DHCP lease change,
        // and other printers may legitimately be on the same network. Legacy printers
        // send no serial in their discovery reply, so match those on the printer name.
        await discoveryTable.connectTo(
          target.manualConnectType === 'legacy' ? target.toSeededPrinter().Name : target.serialNumber
        );
        await dismissConnectedWarningIfPresent(electronApp);

        // The profile already holds this printer's check code after step 1, so the
        // prompt is normally skipped. Answer it if it does appear, but stop looking as
        // soon as the tab connects instead of waiting out a fixed timeout.
        await expect
          .poll(
            async () => {
              if ((await mainWindow.getConnectedTabCount()) > 0) {
                return true;
              }
              const prompt = await CheckCodePrompt.findOptional(electronApp, 250);
              if (prompt) {
                await prompt.submit(target.checkCode);
              }
              return false;
            },
            { timeout: 60_000, message: 'discovery connect should reach a connected tab' }
          )
          .toBe(true);

        await mainWindow.waitForConnectedPrinters(1);
        await mainWindow.expectDashboardVisible();

        session().assertNoRendererErrors();
      });

      // Since 1.0.5-alpha.9 a named printer type skips the TCP probe, so the form must
      // supply the serial and check code a discovery broadcast would have carried, and
      // the check code it collects must be used directly with no second prompt.
      // Needs an empty profile (see the file header), so it is the one extra launch.
      test('connects through the manual connect form without prompting twice for the check code', async () => {
        test.skip(
          !descriptor.supportsManualConnect,
          'Manual connect always dials the firmware default ports (8899/8898); this emulator instance runs on alternate ports so only one instance per machine can be reached this way.'
        );

        if (app) {
          await closeFFUI(app);
          app = undefined;
        }

        app = await launchFFUI();
        const freshWindow = new MainWindow(app.mainWindow, app.electronApp);

        await freshWindow.openConnectFlow();
        const connectChoice = await ConnectChoiceDialog.waitFor(app.electronApp);
        await connectChoice.chooseEnterIp();

        const manualConnect = await ManualConnectDialog.waitFor(app.electronApp);

        await manualConnect.fill({
          ipAddress: target.ipAddress,
          type: target.manualConnectType,
          serialNumber: target.serialNumber,
          checkCode: target.checkCode,
        });

        // With the type selected: modern types must ask for credentials; legacy must not.
        expect(await manualConnect.requiresCredentials()).toBe(target.manualConnectType !== 'legacy');
        await manualConnect.submit();

        await dismissConnectedWarningIfPresent(app.electronApp);

        // The form already collected the check code, so a second prompt is a regression.
        const duplicatePrompt = await CheckCodePrompt.findOptional(app.electronApp, 4_000);
        expect(duplicatePrompt, 'manual connect should not prompt for the check code twice').toBeNull();

        await freshWindow.waitForConnectedPrinters(1);
        await freshWindow.expectDashboardVisible();

        app.assertNoRendererErrors();
      });
    });
  }
});

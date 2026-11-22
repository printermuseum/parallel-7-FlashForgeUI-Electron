/**
 * @fileoverview Printer status and capability API route registrations for the WebUI server.
 *
 * Handles status polling, feature discovery, and material station insight endpoints with
 * shared context resolution so browser clients can query different printers independently.
 */

import {
  MaterialStationStatusResponse,
  PrinterFeatures,
  PrinterStatusResponse,
  StandardAPIResponse,
} from '@shared/types/web-api.types.js';
import type { Response, Router } from 'express';
import { createValidationError, SlotConfigRequestSchema } from '../../schemas/web-api.schemas.js';
import { toAppError } from '../../../utils/error.utils.js';
import type { AuthenticatedRequest } from '../auth-middleware.js';
import { type RouteDependencies, resolveContext, sendErrorResponse } from './route-helpers.js';

export function registerPrinterStatusRoutes(router: Router, deps: RouteDependencies): void {
  router.get('/printer/status', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const contextResult = resolveContext(req, deps, { requireBackendReady: true });
      if (!contextResult.success) {
        return sendErrorResponse<PrinterStatusResponse>(res, contextResult.statusCode, contextResult.error);
      }

      const { contextId } = contextResult;
      const statusResult = await deps.backendManager.getPrinterStatus(contextId);
      const snapshot = statusResult.snapshot;

      if (!statusResult.success || !snapshot) {
        return sendErrorResponse<PrinterStatusResponse>(res, 500, statusResult.error || 'Failed to get printer status');
      }

      // Same field meanings as the WebSocket status payload (WebSocketManager).
      const job = snapshot.job;
      const progress = job?.progress;
      const chamber = snapshot.temperatures.chamber;
      const response: PrinterStatusResponse = {
        success: true,
        status: {
          printerState: snapshot.state,
          bedTemperature: Math.round(snapshot.temperatures.bed.current),
          bedTargetTemperature: Math.round(snapshot.temperatures.bed.target),
          nozzleTemperature: Math.round(snapshot.temperatures.extruder.current),
          nozzleTargetTemperature: Math.round(snapshot.temperatures.extruder.target),
          progress: progress?.percentage ?? 0,
          currentLayer: progress?.currentLayer ?? 0,
          totalLayers: progress?.totalLayers ?? 0,
          jobName: job?.fileName || null,
          timeElapsed: progress ? Math.round(progress.elapsedSeconds / 60) : undefined,
          timeRemaining: progress?.timeRemainingMinutes ?? undefined,
          filtrationMode: snapshot.filtration.mode,
          estimatedWeight: progress?.weightUsed || undefined,
          estimatedLength: progress?.lengthUsed || undefined,
          cumulativeFilament: snapshot.cumulative?.totalFilamentMeters,
          cumulativePrintTime: snapshot.cumulative?.totalPrintTimeMinutes,
          formattedEta: progress?.formattedEta || undefined,
          completionTime: progress?.completionTime ? progress.completionTime.toISOString() : null,
          elapsedTimeSeconds: progress?.elapsedSeconds,
          toolTemps:
            snapshot.toolTemps.length > 1
              ? snapshot.toolTemps.map((tool) => ({
                  current: Math.round(tool.current),
                  target: Math.round(tool.target),
                }))
              : undefined,
          chamberTemperature: chamber ? Math.round(chamber.current) : undefined,
          chamberTargetTemperature: chamber ? Math.round(chamber.target) : undefined,
          hasChamberControl: chamber ? true : undefined,
          isCreator5Pro: deps.backendManager.getBackendForContext(contextId)?.modelType === 'creator-5-pro',
          tvocLevel: snapshot.filtration.tvocLevel,
        },
      };

      return res.json(response);
    } catch (error) {
      const appError = toAppError(error);
      return sendErrorResponse<PrinterStatusResponse>(res, 500, appError.message);
    }
  });

  router.get('/printer/features', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const contextResult = resolveContext(req, deps, { requireBackendReady: true });
      if (!contextResult.success) {
        return sendErrorResponse<StandardAPIResponse>(res, contextResult.statusCode, contextResult.error);
      }

      const { contextId } = contextResult;
      const features = deps.backendManager.getFeatures(contextId);

      if (!features) {
        return sendErrorResponse<StandardAPIResponse>(res, 500, 'Failed to get printer features');
      }

      // Capabilities come from ff-api (`features.capabilities`), never from the model name.
      const caps = features.capabilities;
      const hasMultiTool = caps.toolCount > 1;
      // The TVOC readout is shown on the Creator 5 Pro only (display policy).
      const isCreator5Pro = caps.model === 'creator-5-pro';

      const featureResponse: PrinterFeatures = {
        hasCamera: deps.backendManager.isFeatureAvailable(contextId, 'camera'),
        hasLED: deps.backendManager.isFeatureAvailable(contextId, 'led-control'),
        hasFiltration: deps.backendManager.isFeatureAvailable(contextId, 'filtration'),
        hasMaterialStation: deps.backendManager.isFeatureAvailable(contextId, 'material-station'),
        canPause: true,
        canResume: true,
        canCancel: true,
        ledUsesLegacyAPI: caps.led.transport === 'tcp',
        hasMultiTool,
        isCreator5Pro,
        gcodeCommands: { available: caps.gcode.available },
      };

      return res.json({
        success: true,
        features: featureResponse,
      });
    } catch (error) {
      const appError = toAppError(error);
      return sendErrorResponse<StandardAPIResponse>(res, 500, appError.message);
    }
  });

  router.get('/printer/material-station', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const contextResult = resolveContext(req, deps, { requireBackendReady: true });
      if (!contextResult.success) {
        return sendErrorResponse<MaterialStationStatusResponse>(res, contextResult.statusCode, contextResult.error);
      }

      const { contextId } = contextResult;
      if (!deps.backendManager.isFeatureAvailable(contextId, 'material-station')) {
        return res.status(200).json({
          success: false,
          error: 'Material station not available on this printer',
        } satisfies MaterialStationStatusResponse);
      }

      const status = deps.backendManager.getMaterialStationStatus(contextId);
      const response: MaterialStationStatusResponse = {
        success: true,
        status: status ?? null,
      };
      return res.json(response);
    } catch (error) {
      const appError = toAppError(error);
      return sendErrorResponse<MaterialStationStatusResponse>(res, 500, appError.message);
    }
  });

  // Configure a material-station slot's material + color. The client's slot editor
  // has already snapped the material/color onto the printer's fixed palette (AD5X or
  // Creator 5), so this writes explicit values; ff-api normalizes the color `#` on
  // the wire per model. Applies to AD5X and Creator 5 / 5 Pro.
  router.post('/printer/material-station/slot', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const contextResult = resolveContext(req, deps, { requireBackendReady: true });
      if (!contextResult.success) {
        return sendErrorResponse<StandardAPIResponse>(res, contextResult.statusCode, contextResult.error);
      }

      const validation = SlotConfigRequestSchema.safeParse(req.body);
      if (!validation.success) {
        const validationError = createValidationError(validation.error);
        return sendErrorResponse<StandardAPIResponse>(res, 400, validationError.error);
      }
      const { slot, materialName, colorHex } = validation.data;

      if (!deps.backendManager.isFeatureAvailable(contextResult.contextId, 'material-station')) {
        return sendErrorResponse<StandardAPIResponse>(res, 400, 'Material station not available on this printer');
      }

      const result = await deps.backendManager.configureMaterialSlot(
        contextResult.contextId,
        slot,
        materialName,
        colorHex
      );

      const response: StandardAPIResponse = {
        success: result.success,
        message: result.success ? `Slot ${slot} configured` : undefined,
        error: result.error,
      };
      return res.status(result.success ? 200 : 500).json(response);
    } catch (error) {
      const appError = toAppError(error);
      return sendErrorResponse<StandardAPIResponse>(res, 500, appError.message);
    }
  });
}

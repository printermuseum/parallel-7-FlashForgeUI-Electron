/**
 * @fileoverview Tests for the material mapping checks of the job start routes.
 *
 * POST /jobs/start (file already on the printer) and POST /jobs/upload/start
 * (staged upload) must accept several tools on the same material station slot -
 * a black, white, black, white file on a station with one black and one white
 * spool - and must still reject a tool that is mapped twice.
 */

import express from 'express';
import { registerJobRoutes } from '../job-routes.js';
import { registerJobUploadRoutes } from '../job-upload-routes.js';
import { findDuplicateToolMappingError } from '../route-helpers.js';
import { startTestServer, type TestServerHandle } from '../test-server.js';

const UPLOAD_ID = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';

jest.mock('../../../../services/job-tracking.js', () => ({
  armUploadedJob: jest.fn().mockResolvedValue({ armed: false, reason: 'test' }),
  clearTrackedJob: jest.fn(),
  commitStoredFileJob: jest.fn(),
  prepareStoredFileJob: jest.fn().mockResolvedValue({ reason: 'test' }),
  toolIdForFilament: jest.fn(),
}));

jest.mock('../../../../services/ThumbnailCacheService.js', () => ({
  getThumbnailCacheService: jest.fn(),
}));

jest.mock('@parallel-7/slicer-meta', () => ({
  parseSlicerFile: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../upload-staging.js', () => ({
  discardStagedUpload: jest.fn().mockResolvedValue(undefined),
  getStagedUpload: jest
    .fn()
    .mockImplementation((id: string) =>
      id === '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d'
        ? { id, fileName: 'four-color.3mf', filePath: '/tmp/four-color.3mf' }
        : undefined
    ),
  isAllowedJobFileName: jest.fn().mockReturnValue(true),
  stageUpload: jest.fn(),
}));

function mapping(toolId: number, slotId: number) {
  return {
    toolId,
    slotId,
    materialName: 'PLA',
    toolMaterialColor: slotId === 1 ? '#111111' : '#FFFFFF',
    slotMaterialColor: slotId === 1 ? '#111111' : '#FFFFFF',
  };
}

/** Black, white, black, white from slots 1 and 2. */
const SHARED_SLOT_MAPPINGS = [mapping(0, 1), mapping(1, 2), mapping(2, 1), mapping(3, 2)];
const DUPLICATE_TOOL_MAPPINGS = [mapping(0, 1), mapping(0, 2)];

describe('findDuplicateToolMappingError', () => {
  it('accepts several tools on one slot', () => {
    expect(findDuplicateToolMappingError(SHARED_SLOT_MAPPINGS)).toBeNull();
  });

  it('rejects a tool that is mapped twice', () => {
    expect(findDuplicateToolMappingError(DUPLICATE_TOOL_MAPPINGS)).toBe('Duplicate toolId in materialMappings: 0');
  });
});

describe('job start routes with shared material slots', () => {
  let server: TestServerHandle;
  const backendManager = {
    isBackendReady: jest.fn().mockReturnValue(true),
    isFeatureAvailable: jest.fn().mockReturnValue(true),
    startJob: jest.fn().mockResolvedValue({ success: true }),
    uploadFile: jest.fn().mockResolvedValue({ success: true, fileName: 'four-color.3mf', started: false }),
  };

  beforeAll(async () => {
    const deps = {
      backendManager,
      contextManager: {
        getActiveContextId: jest.fn().mockReturnValue('context-1'),
        getContext: jest.fn().mockReturnValue({ id: 'context-1', printerDetails: { Name: 'AD5X' } }),
      },
      connectionManager: {},
      configManager: {},
      spoolmanService: {},
    } as any;
    server = await startTestServer((app) => {
      const router = express.Router();
      registerJobRoutes(router, deps);
      registerJobUploadRoutes(router, deps);
      app.use('/api', router);
    });
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    backendManager.startJob.mockClear();
    backendManager.uploadFile.mockClear();
  });

  async function post(path: string, body: unknown): Promise<{ status: number; body: any }> {
    const response = await fetch(`${server.baseUrl}/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  it('/jobs/start passes every mapping on when tools share a slot', async () => {
    const result = await post('/jobs/start', {
      filename: 'four-color.3mf',
      startNow: false,
      materialMappings: SHARED_SLOT_MAPPINGS,
    });

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(backendManager.startJob).toHaveBeenCalledTimes(1);
    expect(backendManager.startJob.mock.calls[0][1].additionalParams.materialMappings).toEqual(SHARED_SLOT_MAPPINGS);
  });

  it('/jobs/start still rejects a tool that is mapped twice', async () => {
    const result = await post('/jobs/start', {
      filename: 'four-color.3mf',
      materialMappings: DUPLICATE_TOOL_MAPPINGS,
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe('Duplicate toolId in materialMappings: 0');
    expect(backendManager.startJob).not.toHaveBeenCalled();
  });

  it('/jobs/start rejects a slot outside 1-4', async () => {
    const result = await post('/jobs/start', {
      filename: 'four-color.3mf',
      materialMappings: [mapping(0, 5)],
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe('Validation failed');
    expect(backendManager.startJob).not.toHaveBeenCalled();
  });

  it('/jobs/upload/start passes every mapping on when tools share a slot', async () => {
    const result = await post('/jobs/upload/start', {
      uploadId: UPLOAD_ID,
      startNow: false,
      materialMappings: SHARED_SLOT_MAPPINGS,
    });

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(backendManager.uploadFile).toHaveBeenCalledTimes(1);
    expect(backendManager.uploadFile.mock.calls[0][4]).toEqual(SHARED_SLOT_MAPPINGS);
  });

  it('/jobs/upload/start still rejects a tool that is mapped twice', async () => {
    const result = await post('/jobs/upload/start', {
      uploadId: UPLOAD_ID,
      materialMappings: DUPLICATE_TOOL_MAPPINGS,
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe('Duplicate toolId in materialMappings: 0');
    expect(backendManager.uploadFile).not.toHaveBeenCalled();
  });
});

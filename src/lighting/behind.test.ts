import { describe, expect, it } from 'vitest';
import { continueWithReadOnlyDepth } from './behind';

describe('reading the depth buffer in the pass that tests against it', () => {
  it('closes the pass and goes on with the same targets and a depth buffer nobody can write', () => {
    const log: string[] = [];
    const opened: { color: string[]; depth: Record<string, unknown> }[] = [];
    const descriptor = {
      colorAttachments: [{ loadOp: 'clear' }, { loadOp: 'clear' }],
      depthStencilAttachment: { view: 'the depth', depthReadOnly: false, depthLoadOp: 'clear' as string | undefined, depthStoreOp: 'store' as string | undefined },
    };
    const data = {
      descriptor,
      currentPass: { end: () => void log.push('end') } as { end(): void } | null,
      encoder: {
        beginRenderPass: (d: unknown) => {
          log.push('begin');
          const { colorAttachments, depthStencilAttachment } = d as typeof descriptor;
          opened.push({ color: colorAttachments.map((c) => c.loadOp), depth: { ...depthStencilAttachment } });
          return { end: () => void log.push('end of the second') };
        },
      },
    };
    const context = { viewport: true, scissor: false };
    const backend = {
      get: () => data, updateViewport: () => void log.push('viewport'), updateScissor: () => void log.push('scissor'),
      _continueTimestampQuery: () => void log.push('timing'), _resetRenderContextData: () => void log.push('forget bindings'),
    };
    continueWithReadOnlyDepth({ backend, _currentRenderContext: context, _precompilationState: null, getRenderTarget: () => null } as never);
    expect(log).toEqual(['end', 'timing', 'begin', 'forget bindings', 'viewport']);
    // The colours go on; the depth is neither loaded nor stored, which WebGPU demands of a read-only one.
    expect(opened).toEqual([{ color: ['load', 'load'], depth: { view: 'the depth', depthReadOnly: true, depthLoadOp: undefined, depthStoreOp: undefined } }]);
    // three uses the description again for the next frame, where the depth is drawn as usual.
    expect(descriptor.depthStencilAttachment).toEqual({ view: 'the depth', depthReadOnly: false, depthLoadOp: 'load', depthStoreOp: 'store' });
    data.currentPass!.end();
    expect(log.at(-1)).toBe('end of the second');
  });
});

import { LightsNode, PointLight, SpotLight } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { keepLightsKey } from './shortcuts';

describe('the key of a list of lights', () => {
  it('is the one three.js works out, whatever happens to the lights', () => {
    const plain = new LightsNode();
    const kept = keepLightsKey(new LightsNode());
    const lamp = new PointLight();
    const spot = new SpotLight();
    const same = () => {
      const key = plain.getCacheKey(true);
      expect(kept.getCacheKey(true)).toBe(key);
      expect(kept.getCacheKey(true)).toBe(key);
      return key;
    };
    const keys = [same()];
    for (const change of [
      () => [plain, kept].forEach((node) => node.setLights([lamp])),
      () => [plain, kept].forEach((node) => node.setLights([lamp, spot])),
      () => void (spot.castShadow = true),
      () => void (lamp.castShadow = true),
      () => [plain, kept].forEach((node) => node.setLights([spot])),
    ]) {
      change();
      keys.push(same());
    }
    expect(new Set(keys).size).toBe(keys.length);
    [plain, kept].forEach((node) => node.setLights([]));
    expect(same()).toBe(keys[0]);
  });

  it('is worked out in full when it is part of another key', () => {
    const plain = new LightsNode();
    const kept = keepLightsKey(new LightsNode());
    kept.getCacheKey(true);
    expect(kept.getCacheKey(true, new Set())).toBe(plain.getCacheKey(true, new Set()));
  });

  it('is worked out only when the lights change', () => {
    const node = new LightsNode();
    let times = 0;
    const full = node.getCacheKey.bind(node);
    node.getCacheKey = (...args) => {
      times++;
      return full(...args);
    };
    keepLightsKey(node);
    for (let i = 0; i < 5; i++) node.getCacheKey(true);
    node.setLights([new PointLight()]);
    for (let i = 0; i < 5; i++) node.getCacheKey(true);
    expect(times).toBe(2);
  });
});

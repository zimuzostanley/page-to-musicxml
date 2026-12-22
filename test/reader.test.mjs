import assert from 'node:assert/strict'
import { test } from 'node:test'
import { devices } from 'playwright'
import { readerOptions } from '../dist/reader.js'

test('recognition uses CPU on mobile, including tablets using desktop Safari', () => {
  for (const [userAgent, platform, ios] of [
    [devices['Pixel 7'].userAgent, 'Linux armv8l', false],
    ['Mozilla/5.0 (Linux; Android 13; Pixel Tablet) Chrome/135.0 Safari/537.36', 'Linux armv8l', false],
    [devices['iPhone 13'].userAgent, 'iPhone', true],
    [devices['Desktop Safari'].userAgent, 'MacIntel', true],
  ]) {
    const options = readerOptions({ userAgent, platform, maxTouchPoints: 5 })
    assert.equal(options.noGpu, true, userAgent)
    assert.equal(options.ios, ios, userAgent)
  }
})

test('desktop recognition can use WebGPU, including on a touchscreen PC', () => {
  for (const [device, platform, maxTouchPoints] of [
    ['Desktop Chrome', 'Win32', 10],
    ['Desktop Safari', 'MacIntel', 0],
  ]) {
    const options = readerOptions({ userAgent: devices[device].userAgent, platform, maxTouchPoints })
    assert.equal(options.noGpu, false)
    assert.equal(options.ios, false)
  }
})

test('the processor choice overrides the default without dropping mobile memory safeguards', () => {
  const ipad = { userAgent: devices['Desktop Safari'].userAgent, platform: 'MacIntel', maxTouchPoints: 5 }
  assert.deepEqual(readerOptions(ipad, 'gpu'), { ...readerOptions(ipad), noGpu: false })
  assert.equal(readerOptions({ ...ipad, maxTouchPoints: 0 }, 'cpu').noGpu, true)
})

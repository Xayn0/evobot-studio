import { TASK_METADATA } from '../types/sim';
import type { RobotTaskId } from '../types/sim';
import type { Rng } from './prng';

/**
 * Flat weight layout, per dense layer `l` (in -> out):
 *   [ out * in weights, row-major by output neuron ][ out biases ]
 * layers are concatenated in order.
 */

function sanitizeHidden(size: number): number {
  return Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 8;
}

/** [inputs, hidden1, hidden2, outputs] for a task. */
export function getLayerSizes(task: RobotTaskId, hiddenLayers: [number, number]): number[] {
  const meta = TASK_METADATA[task];
  return [
    meta.inputCount,
    sanitizeHidden(hiddenLayers[0]),
    sanitizeHidden(hiddenLayers[1]),
    meta.outputCount,
  ];
}

/** Total parameter count (weights + biases) of a dense network. */
export function computeWeightCount(layerSizes: number[]): number {
  let count = 0;
  for (let l = 0; l < layerSizes.length - 1; l++) {
    count += layerSizes[l] * layerSizes[l + 1] + layerSizes[l + 1];
  }
  return count;
}

/** Xavier/Glorot-normal weights (std = sqrt(2 / (fanIn + fanOut))), zero biases. */
export function createRandomWeights(layerSizes: number[], rng: Rng): number[] {
  const weights = new Array<number>(computeWeightCount(layerSizes));
  let idx = 0;
  for (let l = 0; l < layerSizes.length - 1; l++) {
    const fanIn = layerSizes[l];
    const fanOut = layerSizes[l + 1];
    const std = Math.sqrt(2 / (fanIn + fanOut));
    for (let i = 0; i < fanIn * fanOut; i++) weights[idx++] = rng.gaussian() * std;
    for (let i = 0; i < fanOut; i++) weights[idx++] = 0;
  }
  return weights;
}

export interface ForwardResult {
  outputs: number[];
  hidden1: number[];
  hidden2: number[];
  /** [inputs, hidden1, hidden2, outputs] — one array per layer, for visualization. */
  activations: number[][];
}

/**
 * Dense tanh MLP forward pass (tanh on hidden AND output layers => motor commands in [-1, 1]).
 * Non-finite or missing inputs are treated as 0; neurons whose pre-activation is non-finite
 * (corrupt / short weight vectors) output 0, so NaN never propagates.
 */
export function forwardWithActivations(
  weights: number[] | Float32Array,
  layerSizes: number[],
  inputs: number[],
): ForwardResult {
  const layerCount = layerSizes.length;
  const activations: number[][] = new Array(layerCount);

  const first = new Array<number>(layerSizes[0]);
  for (let i = 0; i < first.length; i++) {
    const v = inputs[i];
    first[i] = Number.isFinite(v) ? v : 0;
  }
  activations[0] = first;

  let offset = 0;
  for (let l = 0; l < layerCount - 1; l++) {
    const inSize = layerSizes[l];
    const outSize = layerSizes[l + 1];
    const prev = activations[l];
    const out = new Array<number>(outSize);
    const biasBase = offset + inSize * outSize;
    for (let o = 0; o < outSize; o++) {
      let sum = weights[biasBase + o];
      const rowBase = offset + o * inSize;
      for (let i = 0; i < inSize; i++) sum += weights[rowBase + i] * prev[i];
      out[o] = Number.isFinite(sum) ? Math.tanh(sum) : 0;
    }
    activations[l + 1] = out;
    offset = biasBase + outSize;
  }

  return {
    outputs: activations[layerCount - 1],
    hidden1: layerCount > 2 ? activations[1] : [],
    hidden2: layerCount > 3 ? activations[2] : [],
    activations,
  };
}

/**
 * Extracts one dense layer for synaptic visualization.
 * `matrix[o][i]` is the weight from neuron `i` of layer `layerIndex` to neuron `o` of layer `layerIndex + 1`.
 */
export function extractLayerWeights(
  weights: number[],
  layerSizes: number[],
  layerIndex: number,
): { matrix: number[][]; bias: number[] } {
  if (layerIndex < 0 || layerIndex >= layerSizes.length - 1) return { matrix: [], bias: [] };

  let offset = 0;
  for (let l = 0; l < layerIndex; l++) offset += layerSizes[l] * layerSizes[l + 1] + layerSizes[l + 1];

  const inSize = layerSizes[layerIndex];
  const outSize = layerSizes[layerIndex + 1];
  const matrix: number[][] = [];
  for (let o = 0; o < outSize; o++) {
    const row = new Array<number>(inSize);
    const rowBase = offset + o * inSize;
    for (let i = 0; i < inSize; i++) {
      const w = weights[rowBase + i];
      row[i] = Number.isFinite(w) ? w : 0;
    }
    matrix.push(row);
  }
  const biasBase = offset + inSize * outSize;
  const bias = new Array<number>(outSize);
  for (let o = 0; o < outSize; o++) {
    const b = weights[biasBase + o];
    bias[o] = Number.isFinite(b) ? b : 0;
  }
  return { matrix, bias };
}

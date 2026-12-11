import { Skia, type SkImage } from '@shopify/react-native-skia';
import { loadTensorflowModel, type TfliteModel } from 'react-native-fast-tflite';
import { coverage, fromConfidence, toTensor } from './selfie';

let model: Promise<TfliteModel> | null = null;
const load = () => (model ??= loadTensorflowModel(require('../../assets/models/selfie_segmenter.tflite'), []).catch((e) => ((model = null), Promise.reject(e))));

/** On-device person segmentation. Offline; ~250 kB model bundled with the app. */
export async function segmentPerson(img: SkImage): Promise<{ mask: SkImage; coverage: number; ms: number }> {
  const m = await load();
  const t0 = Date.now();
  const input = toTensor(Skia, img);
  const [out] = await m.run([input.buffer as ArrayBuffer]);
  const conf = new Float32Array(out);
  return { mask: fromConfidence(Skia, conf), coverage: coverage(conf), ms: Date.now() - t0 };
}

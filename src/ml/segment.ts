import { Skia, type SkImage } from '@shopify/react-native-skia';
import { File, Paths } from 'expo-file-system';
import { loadTensorflowModel, type TfliteModel } from 'react-native-fast-tflite';
import { coverage, fromConfidence, toTensor } from './selfie';
import { SELFIE_MODEL_B64 } from './selfieModel';
import { FACE_MODEL_B64, FACE_MODEL_SIZE } from './faceModel';
import { decodeFaces, toFaceTensor, type FaceBox } from './blazeface';

/** Write the embedded model to a real file once, then load it from there (see selfieModel.ts). */
function modelLoader(name: string, b64: string, size: number) {
  let model: Promise<TfliteModel> | null = null;
  const load = async () => {
    const f = new File(Paths.cache, name);
    if (!f.exists || f.size !== size) {
      if (f.exists) f.delete();
      f.create();
      await f.write(b64, { encoding: 'base64' });
    }
    return loadTensorflowModel({ url: f.uri }, []);
  };
  return () => (model ??= load().catch((e) => ((model = null), Promise.reject(e))));
}
const selfie = modelLoader('selfie_segmenter-v1.tflite', SELFIE_MODEL_B64, 249537);
const face = modelLoader('blaze_face_short_range-v1.tflite', FACE_MODEL_B64, FACE_MODEL_SIZE);

/** On-device person segmentation. Offline; ~250 kB model shipped with the app. */
export async function segmentPerson(img: SkImage): Promise<{ mask: SkImage; coverage: number; ms: number }> {
  const m = await selfie();
  const t0 = Date.now();
  const input = toTensor(Skia, img);
  const [out] = await m.run([input.buffer as ArrayBuffer]);
  const conf = new Float32Array(out);
  return { mask: fromConfidence(Skia, conf), coverage: coverage(conf), ms: Date.now() - t0 };
}

/** On-device face detection (faces within a few metres, i.e. selfies and portraits). Offline. */
export async function detectFaces(img: SkImage): Promise<FaceBox[]> {
  const m = await face();
  const inp = toFaceTensor(Skia, img);
  const outs = await m.run([inp.tensor.buffer as ArrayBuffer]);
  // outputs: regressors (896×16) and classificators (896×1); tell them apart by size
  const [reg, cls] = outs[0].byteLength > outs[1].byteLength ? outs : [outs[1], outs[0]];
  return decodeFaces(new Float32Array(reg), new Float32Array(cls), inp);
}

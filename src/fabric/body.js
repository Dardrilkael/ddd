import * as THREE from 'three';
import {createParametricBody} from './parametric-body.js';
import {DEFAULT_BODY_PARAMETERS} from './body-parameters.js';
import {createAnteriorSurfaceDetails} from './anterior-surface-details.js';

export async function loadBodySurfaceData(url, fetchImpl = fetch) {
  const response = await fetchImpl(url);
  if (response.status === 404) {
    throw new Error('Missing body-surface-data.json. Place the supplied local body data file in the repository root.');
  }
  if (!response.ok) {
    throw new Error('Body surface data request failed with HTTP ' + response.status + '.');
  }

  let bodyData;
  try {
    bodyData = await response.json();
  } catch (error) {
    throw new Error('Body surface data is not valid JSON: ' + error.message);
  }
  if (bodyData?.schema !== 'body-surface-data-v1') {
    throw new Error('Unsupported body surface data schema: ' + bodyData?.schema);
  }

  const config = bodyData.data?.config;
  const foot = bodyData.data?.foot;
  const pairedTables = [
    ['profile', 'slopes'], ['torsoSections', 'torsoSlopes'],
    ['thighArch', 'archSlopes'], ['legOpening', 'openingSlopes'],
    ['seatSections', 'seatSlopes'], ['footSections', 'footSlopes'],
    ['toeOutline', 'toeSlopes'], ['dorsalArch', 'dorsalArchSlopes'],
    ['frontTurn', 'turnSlopes'], ['folds', 'foldSlopes']
  ];
  for (const [samples, tangents] of pairedTables) {
    if (!Array.isArray(config?.[samples]) || !Array.isArray(config?.[tangents])
        || config[samples].length !== config[tangents].length) {
      throw new Error('Body surface data has an invalid table pair: ' + samples + '/' + tangents + '.');
    }
  }
  for (const name of ['vertices', 'midfoot', 'chart', 'tintDistance', 'tri', 'absorption']) {
    const descriptor = foot?.[name];
    if (descriptor?.$typedArray !== 'Uint8Array'
        || typeof descriptor.backingBufferBase64 !== 'string'
        || descriptor.backingByteLength !== descriptor.byteLength
        || descriptor.backingByteLength !== descriptor.length) {
      throw new Error('Body surface data has an invalid binary descriptor: ' + name + '.');
    }
  }
  if (!Number.isInteger(foot?.seam) || foot.nails !== foot.seam + 128
      || !Array.isArray(foot.plates) || foot.plates.length !== 5) {
    throw new Error('Body surface data has invalid foot topology metadata.');
  }
  return bodyData;
}

/** Create the table-driven apparel fitting surface and its attachment rig. */
export function createBody({
  THREE: Three = THREE,
  bodyGroup,
  material,
  bodyData,
  bodyParameters = DEFAULT_BODY_PARAMETERS
}) {
  if (!bodyGroup) throw new Error('createBody requires a body group.');
  if (!material) throw new Error('createBody requires a skin material.');
  if (!bodyData) throw new Error('createBody requires body surface data.');
  const body = createParametricBody({THREE: Three, bodyGroup, material, bodyData, bodyParameters});
  // These patches are not attached to the skeleton, so nothing shows them, and
  // building them casts thousands of rays at the body. Build only on request.
  let details = null;
  Object.defineProperty(body, 'anteriorSurfaceDetails', {
    configurable: true,
    get() {
      if (!details) {
        details = createAnteriorSurfaceDetails({THREE: Three, bodyGroup, body, material});
        details.setVisible(false);
      }
      return details;
    }
  });
  const disposeBody = body.dispose.bind(body);
  body.dispose = () => {
    details?.dispose();
    disposeBody();
  };
  return body;
}

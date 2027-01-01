// A worker has no import map, so Three is loaded by the address index.html uses.
import * as THREE from 'https://unpkg.com/three@0.160.0/build/three.module.js';
import {createSoftSkin} from './soft-skin.js';
import {hostSoftSkin} from './soft-skin-thread.js';

hostSoftSkin(self, THREE, createSoftSkin);

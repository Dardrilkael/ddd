import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
export function createScene(THREE,{alpha=false}={}){
 const scene=new THREE.Scene();scene.background=new THREE.Color(0xe9edf0);
 const aspect=innerWidth/innerHeight,halfHeight=4.5;const camera=new THREE.OrthographicCamera(-halfHeight*aspect,halfHeight*aspect,halfHeight,-halfHeight,.01,300);camera.aspect=aspect;camera.up.set(0,0,1);
 const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,alpha});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setSize(innerWidth,innerHeight);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;document.body.appendChild(renderer.domElement);
 const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.dampingFactor=.075;controls.minDistance=5;controls.maxDistance=36;
 scene.add(new THREE.HemisphereLight(0xffffff,0x68737c,1.25));const key=new THREE.DirectionalLight(0xffffff,1.55);key.position.set(-4,7,7);scene.add(key);const fill=new THREE.DirectionalLight(0xe5edf2,.62);fill.position.set(5,4,1);scene.add(fill);const rim=new THREE.DirectionalLight(0xd3e0e8,.34);rim.position.set(0,-5,4);scene.add(rim);const rearFill=new THREE.DirectionalLight(0xf4f7fa,.95);rearFill.position.set(0,-6,2.5);scene.add(rearFill);
 const limbMat=new THREE.MeshPhysicalMaterial({color:0x98a3aa,roughness:.88,metalness:0,clearcoat:0,clearcoatRoughness:1,sheen:0,sheenColor:new THREE.Color(0xb6c0c6),sheenRoughness:1});const torsoMat=new THREE.MeshPhysicalMaterial({vertexColors:true,roughness:.88,metalness:0,clearcoat:0,clearcoatRoughness:1,sheen:0,sheenColor:new THREE.Color(0xb6c0c6),sheenRoughness:1,side:THREE.DoubleSide});
 const markerBase=0x71818a,markerActive=0x5a9cff,markerGeo=new THREE.SphereGeometry(1,16,12),bodyGroup=new THREE.Group();scene.add(bodyGroup);
 return {scene,camera,renderer,controls,limbMat,torsoMat,markerBase,markerActive,markerGeo,bodyGroup};
}

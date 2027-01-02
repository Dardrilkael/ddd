import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
export function createScene(THREE,{alpha=false}={}){
 const scene=new THREE.Scene();scene.background=new THREE.Color(0xe9edf0);
 const aspect=innerWidth/innerHeight,halfHeight=4.5;const camera=new THREE.OrthographicCamera(-halfHeight*aspect,halfHeight*aspect,halfHeight,-halfHeight,.01,300);camera.aspect=aspect;camera.up.set(0,0,1);
 const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,alpha});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setSize(innerWidth,innerHeight);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;document.body.appendChild(renderer.domElement);
 const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.dampingFactor=.075;controls.minDistance=5;controls.maxDistance=36;
 // The world is z up: without this the hemisphere's sky would come from the front.
 const sky=new THREE.HemisphereLight(0xeef3ff,0xb3a6a0,1.15);sky.position.set(0,0,1);scene.add(sky);
 // A warm key from the front left, a weak cool fill, and two rims that outline the silhouette.
 const key=new THREE.DirectionalLight(0xfff0e2,2.1);key.position.set(-5,6,5);scene.add(key);const fill=new THREE.DirectionalLight(0xdfe8f5,.55);fill.position.set(6,5,0);scene.add(fill);const rim=new THREE.DirectionalLight(0xcfe0ff,1.5);rim.position.set(5,-6,3);scene.add(rim);const rearFill=new THREE.DirectionalLight(0xffe3d0,.9);rearFill.position.set(-6,-5,2);scene.add(rearFill);
 // Only the key casts shadows. Its box covers the figure standing, walking or lying down.
 key.castShadow=true;key.shadow.mapSize.set(2048,2048);key.shadow.bias=-.0002;key.shadow.normalBias=.035;
 Object.assign(key.shadow.camera,{left:-6,right:6,top:6,bottom:-6,near:.5,far:24});key.position.setLength(12);
 // An unseen floor that only shows the shadow falling on it.
 const ground=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.ShadowMaterial({opacity:.22}));ground.name='Shadow floor';ground.position.z=-4.545;ground.receiveShadow=true;scene.add(ground);
 const limbMat=new THREE.MeshPhysicalMaterial({color:0x98a3aa,roughness:.88,metalness:0,clearcoat:0,clearcoatRoughness:1,sheen:0,sheenColor:new THREE.Color(0xb6c0c6),sheenRoughness:1});const torsoMat=new THREE.MeshPhysicalMaterial({vertexColors:true,roughness:.88,metalness:0,clearcoat:0,clearcoatRoughness:1,sheen:0,sheenColor:new THREE.Color(0xb6c0c6),sheenRoughness:1,side:THREE.DoubleSide});
 const markerBase=0x71818a,markerActive=0x5a9cff,markerGeo=new THREE.SphereGeometry(1,16,12),bodyGroup=new THREE.Group();scene.add(bodyGroup);
 return {scene,camera,renderer,controls,limbMat,torsoMat,markerBase,markerActive,markerGeo,bodyGroup};
}

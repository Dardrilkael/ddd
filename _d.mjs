import * as THREE from 'three';import fs from 'fs';
import {createUpperBodyGeometry as c} from './src/fabric/upper-body/upper-body.js';
import {createJoints,MOTIONS} from './src/fabric/joints.js';
const g=new THREE.Group(),m=new THREE.Mesh(c({THREE}));g.add(m);
const j=createJoints({THREE,bodyGroup:g,meshes:[m]});let t=0;
const g0=m.geometry,full=Array.from(g0.index.array),info=g0.userData.bodySurface;
const index=[];for(let k=0;k<full.length;k+=3){const i=full[k];if(i>=info.armStart&&g0.attributes.position.getX(i)>0)index.push(...full.slice(k,k+3))}
const P=()=>Array.from(j.meshes[0].geometry.attributes.position.array);
const poses=[Array.from(g0.attributes.position.array)];
for(const pose of [{rightElbow:25},MOTIONS.walk(1.2)]){j.setPose(pose);for(let i=0;i<60;i++)j.update(t+=1/60);poses.push(P())}
fs.writeFileSync('/tmp/m.json',JSON.stringify({poses,index}));

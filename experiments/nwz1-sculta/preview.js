import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import metadata from './metadata.json';

export async function addTower(viewer) {
  const { THREE, shared, scenes } = viewer;
  const loader = new GLTFLoader();
  const tower = new THREE.Group();
  for (const name of ['nwz1', 'nwz1-far']) {
    const model = await loader.loadAsync(new URL(`./glb/${name}.glb`, import.meta.url).href);
    tower.add(shared.apply(model.scene));
  }
  const { worldPosition, rotationYDeg } = metadata.frame.value;
  tower.position.fromArray(worldPosition);
  tower.rotation.y = rotationYDeg * Math.PI / 180;
  scenes.campus.add(tower);
  tower.updateMatrixWorld(true);
  return tower;
}

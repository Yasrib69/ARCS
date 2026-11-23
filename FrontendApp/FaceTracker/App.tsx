import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Button, StyleSheet, LayoutChangeEvent } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';

// Use your computer's local IP (run `ipconfig` on Windows, or on mac it is `getifaddr en0`), NOT localhost
const API_URL = 'http://10.22.189.145:8000/detect';

type Box = { x: number; y: number; width: number; height: number };

export default function App() {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

    useEffect(() => {
    if (!ready) return;
    let active = true;

    const loop = async () => {
      while (active) {
        try {
          const photo = await cameraRef.current?.takePictureAsync({
            quality: 0.3,
            base64: true,
            skipProcessing: true,
            shutterSound: false,
          });
          if (!photo?.base64) continue;

          const res = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: photo.base64 }),
          });
          const data = await res.json();
          console.log('response', JSON.stringify(data));
          if (active) setBox(data.faces?.[0] ?? null);
        } catch (e) {
          console.log('detect error', e);
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    };

    loop();
    return () => {
      active = false;
    };
  }, [ready]);

  if (!permission) return <View />;
  if (!permission.granted) {
    return (
      <View style={styles.center}>
        <Text>We need camera access</Text>
        <Button title="Grant permission" onPress={requestPermission} />
      </View>
    );
  }

  const onLayout = (e: LayoutChangeEvent) =>
    setSize({
      width: e.nativeEvent.layout.width,
      height: e.nativeEvent.layout.height,
    });

  return (
    <View style={styles.container} onLayout={onLayout}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing="front"
        onCameraReady={() => setReady(true)}
      />
      {box && (
        <View
          style={[
            styles.box,
            {
              left: box.x * size.width,
              top: box.y * size.height,
              width: box.width * size.width,
              height: box.height * size.height,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'black' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  box: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: '#00ff00',
  },
});
/**
 * A React Native app without Expo (no `expo` package, no Expo Modules), tested with Quiesco: real
 * touches and text through @quiesco/native, a React Native TurboModule. The same app runs in the browser
 * with react-native-web (index.web.js, vite.config.mts), where Playwright gives the input.
 */
import { QuiescoRoot } from '@quiesco/agent';
import { useEffect, useState } from 'react';
import { Linking, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

const ROWS = Array.from({ length: 40 }, (_, i) => i);

function Screen() {
  const [count, setCount] = useState(0);
  const [name, setName] = useState('');
  const [covered, setCovered] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [initialUrl, setInitialUrl] = useState<string | null | undefined>(undefined);
  const [lastUrl, setLastUrl] = useState<string | null>(null);

  useEffect(() => {
    void Linking.getInitialURL().then((url) => setInitialUrl(url));
    const subscription = Linking.addEventListener('url', (event) => setLastUrl(event.url));
    return () => subscription.remove();
  }, []);

  return (
    <SafeAreaView style={styles.screen} testID="home">
      <Text style={styles.title}>Quiesco without Expo</Text>

      <View style={styles.row}>
        <Pressable style={styles.button} testID="increment" onPress={() => setCount((c) => c + 1)}>
          <Text style={styles.buttonText}>Add one</Text>
        </Pressable>
        <Text testID="count">{`Count: ${count}`}</Text>
        {covered ? <View style={styles.cover} testID="cover" /> : null}
      </View>
      <Pressable style={styles.link} testID="toggle-cover" onPress={() => setCovered((c) => !c)}>
        <Text>{covered ? 'Uncover the button' : 'Cover the button'}</Text>
      </Pressable>

      <TextInput style={styles.input} testID="name" placeholder="Your name" value={name} onChangeText={setName} autoCorrect={false} />
      <Text testID="greeting">{name === '' ? 'Hello!' : `Hello, ${name}!`}</Text>

      <Text testID="initial-url">{`Opened with: ${initialUrl === undefined ? '…' : (initialUrl ?? 'nothing')}`}</Text>
      <Text testID="last-url">{`Last link: ${lastUrl ?? 'none'}`}</Text>
      <Text testID="picked">{`Picked: ${picked ?? 'none'}`}</Text>

      <ScrollView style={styles.list} testID="list">
        {ROWS.map((i) => (
          <Pressable key={i} style={styles.item} testID={`row-${i}`} onPress={() => setPicked(i)}>
            <Text>{`Row ${i}`}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <QuiescoRoot>
      <Screen />
    </QuiescoRoot>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff', padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: '600', marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  button: { backgroundColor: '#1d4ed8', borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 },
  buttonText: { color: '#fff', fontWeight: '600' },
  // Over the whole row: a real touch at the button lands here instead.
  cover: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0, 0, 0, 0.35)' },
  link: { paddingVertical: 6 },
  input: { borderWidth: 1, borderColor: '#9ca3af', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  list: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#9ca3af' },
  item: { paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#d1d5db' },
});

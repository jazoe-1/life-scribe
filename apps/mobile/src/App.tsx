import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { Sprout } from 'lucide-react-native';
import { openForegroundController } from './controller';
import { V25Workspace } from './V25Workspace';
import type { BookController } from '@life/sync';
import {
  clearStoredAuth,
  getStoredAuth,
  getStoredLocale,
  setStoredAuth,
  setStoredLocale,
  type Locale,
} from './i18n';

export default function App() {
  const [controller, setController] = useState<BookController>();
  const [error, setError] = useState('');
  const [account, setAccount] = useState<string | null>(() => getStoredAuth());
  const [locale, setLocale] = useState<Locale>(() => getStoredLocale());

  useEffect(() => {
    if (!account) return;
    let active = true;
    void openForegroundController()
      .then((instance) => {
        if (active) setController(instance);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        const code = reason instanceof Error ? reason.message : '';
        setError(
          code === 'VAULT_OPEN_ELSEWHERE'
            ? '这本作品已在另一个窗口打开。'
            : '暂时无法打开这本作品，请稍后重试。',
        );
      });
    return () => {
      active = false;
    };
  }, [account]);

  const changeLocale = (next: Locale) => {
    setLocale(next);
    setStoredLocale(next);
  };

  if (!account)
    return (
      <LoginScreen
        locale={locale}
        onLocaleChange={changeLocale}
        onLogin={(email) => {
          setStoredAuth(email);
          setAccount(email);
        }}
      />
    );
  if (!controller) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 16,
          padding: 32,
          backgroundColor: '#F2F2F7',
        }}
      >
        <Sprout color="#007AFF" size={32} />
        <Text style={{ color: '#1D1D1F', fontSize: 16 }}>
          {error || (locale === 'zh' ? '打开这本作品…' : 'Opening your work…')}
        </Text>
        {!error && <ActivityIndicator color="#007AFF" />}
      </View>
    );
  }
  return (
    <Workspace
      controller={controller}
      locale={locale}
      onLocaleChange={changeLocale}
      onSignOut={() => {
        clearStoredAuth();
        setController(undefined);
        setAccount(null);
      }}
    />
  );
}

function Workspace({
  controller,
  locale,
  onLocaleChange,
  onSignOut,
}: {
  controller: BookController;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onSignOut: () => void;
}) {
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return (
    <V25Workspace
      controller={controller}
      library={library}
      locale={locale}
      onLocaleChange={onLocaleChange}
      onSignOut={onSignOut}
    />
  );
}

function LoginScreen({
  locale,
  onLocaleChange,
  onLogin,
}: {
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onLogin: (email: string) => void;
}) {
  const en = locale === 'en';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const submit = () => {
    if (!email.includes('@') || password.length < 4) {
      setMessage(
        en ? 'Enter an email and a password with at least 4 characters.' : '请输入邮箱和至少 4 位密码。',
      );
      return;
    }
    onLogin(email.trim().toLowerCase());
  };
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: '#F2F2F7',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: 440,
          backgroundColor: '#FFFFFF',
          borderRadius: 20,
          padding: 28,
          gap: 18,
        }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Sprout color="#007AFF" size={28} />
            <Text style={{ color: '#1D1D1F', fontSize: 24, fontWeight: '600' }}>life-scribe</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={en ? '切换中文' : 'Switch to English'}
            onPress={() => onLocaleChange(en ? 'zh' : 'en')}
            style={{ minHeight: 44, justifyContent: 'center' }}
          >
            <Text style={{ color: '#007AFF' }}>{en ? '中文' : 'English'}</Text>
          </Pressable>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={{ color: '#1D1D1F', fontSize: 28, fontWeight: '600' }}>{en ? 'Sign in' : '登录'}</Text>
          <Text style={{ color: '#8E8E93', lineHeight: 21 }}>
            {en ? 'Your work stays in your local encrypted library.' : '你的作品保存在本机加密书库中。'}
          </Text>
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ color: '#1D1D1F' }}>{en ? 'Email' : '邮箱'}</Text>
          <TextInput
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
            placeholder="you@example.com"
            style={{
              minHeight: 48,
              borderWidth: 1,
              borderColor: '#E5E5EA',
              borderRadius: 12,
              paddingHorizontal: 14,
              color: '#1D1D1F',
            }}
          />
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ color: '#1D1D1F' }}>{en ? 'Password' : '密码'}</Text>
          <TextInput
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            placeholder={en ? 'At least 4 characters' : '至少 4 位'}
            style={{
              minHeight: 48,
              borderWidth: 1,
              borderColor: '#E5E5EA',
              borderRadius: 12,
              paddingHorizontal: 14,
              color: '#1D1D1F',
            }}
          />
        </View>
        {message ? (
          <Text accessibilityRole="alert" style={{ color: '#E9744B' }}>
            {message}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={en ? 'Sign in' : '登录'}
          onPress={submit}
          style={{
            minHeight: 48,
            borderRadius: 999,
            backgroundColor: '#007AFF',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>{en ? 'Sign in' : '登录'}</Text>
        </Pressable>
        <Text style={{ color: '#8E8E93', fontSize: 12, lineHeight: 18 }}>
          {en
            ? 'Developer accounts use the same sign-in form in local development.'
            : '开发环境账号使用同一个登录表单。'}
        </Text>
      </View>
    </View>
  );
}

import React, { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { pairingCodeSchema, recoveryKeySchema, type DeviceAccount, type Library } from '@life/core';
import type { BookController, PendingDeviceOperation } from '@life/sync';
import { friendlyError } from '@life/ai';
import { downloadFile } from '@life/platform';
import { Button, Field, Hint, serif, usePalette } from '@life/ui';

function PairRequest({
  invitationId,
  request,
  controller,
  done,
}: {
  invitationId: string;
  request: DeviceAccount['pairings'][number]['requests'][number];
  controller: BookController;
  done: () => Promise<void>;
}) {
  const c = usePalette();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (approve: boolean) => {
    setBusy(true);
    setError('');
    try {
      await controller.devices.decide(invitationId, request.id, request.verificationCode, approve);
      await done();
    } catch (error) {
      setError(
        friendlyError(
          error && typeof error === 'object' && 'code' in error ? String(error.code) : 'IDENTITY_FAILED',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      testID="device-pair-request"
      style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: c.line, borderRadius: 8 }}
    >
      <Text style={{ color: c.ink }}>{request.label} 正在请求连接</Text>
      <Text
        selectable
        testID="device-verification-code"
        style={{ color: c.green, fontSize: 28, letterSpacing: 5 }}
      >
        {request.verificationCode}
      </Text>
      <Hint>请在你身边的新设备上核对同一组六位数字。名字由请求设备填写，不能单靠名字判断。</Hint>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Switch
          accessibilityLabel="我已核对新设备上的六位校验码"
          value={checked}
          onValueChange={setChecked}
          disabled={busy}
          trackColor={{ true: c.green }}
        />
        <Text style={{ color: c.ink, flex: 1 }}>我已核对新设备上的六位校验码</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <Button disabled={!checked} busy={busy} onPress={() => void decide(true)}>
          允许这台设备
        </Button>
        <Button variant="secondary" disabled={busy} onPress={() => void decide(false)}>
          拒绝这台设备
        </Button>
      </View>
      {error && <Hint>{error}</Hint>}
    </View>
  );
}
export function DevicePanel({ controller, library }: { controller: BookController; library: Library }) {
  const c = usePalette();
  const [account, setAccount] = useState<DeviceAccount>();
  const [pending, setPending] = useState<PendingDeviceOperation>();
  const [label, setLabel] = useState('这台设备');
  const [code, setCode] = useState('');
  const [key, setKey] = useState('');
  const [invitation, setInvitation] = useState<{ id: string; code: string; expiresAt: string }>();
  const [saved, setSaved] = useState(false);
  const [join, setJoin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState('');
  const [authorizationLost, setAuthorizationLost] = useState(false);
  const connectionVersion = JSON.stringify(library.deviceConnections);
  const refresh = async () => {
    setPending(await controller.devices.pending());
    const state = await controller.devices.account();
    setAccount(state);
    setAuthorizationLost(false);
  };
  useEffect(() => {
    let live = true;
    setAccount(undefined);
    setPending(undefined);
    setInvitation(undefined);
    setError('');
    setAuthorizationLost(false);
    void controller.devices
      .pending()
      .then((value) => {
        if (live) setPending(value);
      })
      .catch(() => {});
    void controller.devices
      .account()
      .then((value) => {
        if (!live) return;
        setAccount(value);
        setAuthorizationLost(false);
        const current = value.devices.find((item) => item.id === value.currentDeviceId);
        if (current) setLabel(current.label);
      })
      .catch((error) => {
        if (
          live &&
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'DEVICE_UNAUTHORIZED'
        )
          setAuthorizationLost(true);
        if (live)
          setError(
            friendlyError(
              error && typeof error === 'object' && 'code' in error ? String(error.code) : 'IDENTITY_FAILED',
            ),
          );
      });
    return () => {
      live = false;
    };
  }, [controller, library.settings.apiUrl, connectionVersion]);
  useEffect(() => {
    setSaved(false);
  }, [pending?.kind]);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'DEVICE_UNAUTHORIZED')
        setAuthorizationLost(true);
      setPending(await controller.devices.pending().catch(() => undefined));
      setError(
        friendlyError(
          error && typeof error === 'object' && 'code' in error ? String(error.code) : 'IDENTITY_FAILED',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  const current = account?.devices.find((item) => item.id === account.currentDeviceId);
  const invitations =
    account?.pairings.filter(
      (item) => !item.consumedAt && !item.revokedAt && Date.parse(item.expiresAt) > Date.now(),
    ) ?? [];
  return (
    <View
      testID="device-panel"
      style={{
        backgroundColor: c.surface,
        borderWidth: 1,
        borderColor: c.line,
        borderRadius: 9,
        padding: 24,
        gap: 18,
      }}
    >
      <Text style={{ color: c.ink, fontFamily: serif, fontSize: 21 }}>在自己的设备间，接着写</Text>
      <Hint>
        配对设备可访问同一份服务端私书空间。每台设备单独授权、单独撤销；本机加密密钥不随配对传输。连接后仍需分别确认素材同步与
        AI 处理。
      </Hint>
      <Field
        label="这台设备的名字"
        value={label}
        onChangeText={setLabel}
        maxLength={60}
        editable={!busy && !pending}
      />
      {current && (
        <Hint>
          当前设备：{current.label} · 凭据有效至 {new Date(current.expiresAt).toLocaleDateString()}
        </Hint>
      )}
      {!pending && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {account && !account.enabled && (
            <Button
              busy={busy}
              disabled={!label.trim()}
              onPress={() => void act(() => controller.devices.enroll(label))}
            >
              为这份私书启用设备管理
            </Button>
          )}
          {account?.enabled && (
            <>
              <Button
                variant="secondary"
                disabled={busy || !label.trim()}
                onPress={() => void act(() => controller.devices.rename(label))}
              >
                保存设备名字
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onPress={() => void act(async () => setInvitation(await controller.devices.invite()))}
              >
                生成一次性配对码
              </Button>
              <Button
                variant="quiet"
                disabled={busy}
                onPress={() => void act(() => controller.devices.renew())}
              >
                续期当前设备
              </Button>
            </>
          )}
          <Button variant="quiet" disabled={busy} onPress={() => setJoin(!join)}>
            {join ? '收起已有私书连接' : '连接已有私书'}
          </Button>
        </View>
      )}
      <Button variant="quiet" disabled={busy} onPress={() => void act(async () => {})}>
        刷新设备与配对请求
      </Button>
      {invitation && invitations.some((item) => item.id === invitation.id) && (
        <View style={{ gap: 10 }}>
          <Field
            label="一次性配对码"
            value={invitation.code}
            editable={false}
            multiline
            style={{ minHeight: 110, fontSize: 12 }}
          />
          <Hint>
            有效至 {new Date(invitation.expiresAt).toLocaleTimeString()}
            ，仅可批准一台设备。请直接交给你自己的新设备；新设备先保存同一连接服务地址，再粘贴此码。此码只在当前页面显示。
          </Hint>
        </View>
      )}
      {invitations.map((item) => (
        <View key={item.id} style={{ gap: 12 }}>
          {item.requests
            .filter((request) => request.status === 'pending')
            .map((request) => (
              <PairRequest
                key={request.id}
                invitationId={item.id}
                request={request}
                controller={controller}
                done={refresh}
              />
            ))}
          <Button
            variant="quiet"
            disabled={busy}
            onPress={() =>
              void act(async () => {
                await controller.devices.cancelInvite(item.id);
                if (invitation?.id === item.id) setInvitation(undefined);
              })
            }
          >
            取消这次配对邀请
          </Button>
        </View>
      ))}
      {pending?.kind === 'pairing' && (
        <View testID="device-pairing-pending" style={{ gap: 12 }}>
          <Text style={{ color: c.ink }}>等待旧设备批准：{pending.label}</Text>
          {pending.verificationCode && (
            <Text
              selectable
              testID="new-device-verification-code"
              style={{ color: c.green, fontSize: 28, letterSpacing: 5 }}
            >
              {pending.verificationCode}
            </Text>
          )}
          <Hint>请在旧设备刷新配对请求，核对六位数字后允许。连接完成前，先不要在这里新增记录。</Hint>
          {pending.status === 'rejected' && <Hint>这次连接已被拒绝或撤销，可以取消后重新准备。</Hint>}
          {pending.status === 'expired' && <Hint>配对已过期，请取消并在旧设备准备新的配对码。</Hint>}
          <Button busy={busy} onPress={() => void act(() => controller.devices.checkPairing())}>
            检查配对结果
          </Button>
          <Button
            variant="quiet"
            disabled={busy}
            onPress={() => void act(() => controller.devices.cancelPending())}
          >
            取消设备连接
          </Button>
          <Hint>取消需要联网确认，避免留下已获准的设备；中断后可在这里继续。</Hint>
        </View>
      )}
      {!pending && join && (
        <View style={{ gap: 14 }}>
          <Hint>
            不同私书空间之间暂不合并材料。新设备使用空白资料库连接；已经属于同一空间的设备可重新授权，保留本机原件和删除记录。
          </Hint>
          <Field
            label="从旧设备取得的配对码"
            value={code}
            onChangeText={setCode}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={220}
            multiline
          />
          <Button
            disabled={busy || !pairingCodeSchema.safeParse(code).success || !label.trim()}
            onPress={() => void act(() => controller.devices.beginPairing(code, label))}
          >
            请求连接这份私书
          </Button>
          <Field
            label="单独保存的恢复密钥"
            value={key}
            onChangeText={setKey}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={200}
            secureTextEntry
          />
          <Button
            variant="secondary"
            disabled={busy || !recoveryKeySchema.safeParse(key).success || !label.trim()}
            onPress={() =>
              void act(async () => {
                await controller.devices.prepareRecovery(key, label);
                setKey('');
              })
            }
          >
            用恢复密钥准备连接
          </Button>
        </View>
      )}
      {pending && pending.kind !== 'pairing' && (
        <View testID="device-recovery-preparation" style={{ gap: 14 }}>
          <Text style={{ color: c.ink }}>
            {pending.kind === 'recovery' ? '先保管新的恢复密钥' : '单独保存这份恢复密钥'}
          </Text>
          <Field
            label="待启用的恢复密钥"
            value={pending.recoveryKey}
            editable={false}
            multiline
            style={{ minHeight: 110, fontSize: 12 }}
          />
          <Hint>
            它能恢复服务端空间的访问权限，请与设备分开保存，不要发送到聊天或公开页面。普通完整备份不包含它，也不能恢复本机加密密钥。
          </Hint>
          {pending.kind === 'recovery' && (
            <Hint>
              继续将使旧恢复密钥失效，并撤销这个空间的所有旧设备。旧设备已下载的离线副本不会被远程擦除。
            </Hint>
          )}
          {pending.submitted && <Hint>请求已发出；结果未确认时请保留新密钥并重试，不要另建恢复请求。</Hint>}
          <Button
            variant="secondary"
            disabled={busy}
            onPress={() =>
              void act(() =>
                downloadFile(
                  'life-scribe-recovery-key.txt',
                  `Life Scribe recovery key\nService: ${pending.serviceUrl}\n${pending.recoveryKey}\nKeep separately from your devices and backups.\n`,
                  'text/plain',
                ),
              )
            }
          >
            保存恢复密钥文件
          </Button>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Switch
              accessibilityLabel="我已单独保存新恢复密钥"
              value={saved}
              onValueChange={setSaved}
              disabled={busy}
              trackColor={{ true: c.green }}
            />
            <Text style={{ color: c.ink, flex: 1 }}>我已单独保存新恢复密钥</Text>
          </View>
          <Button
            busy={busy}
            disabled={!saved}
            onPress={() =>
              void act(() =>
                pending.kind === 'recovery'
                  ? controller.devices.finishRecovery()
                  : controller.devices.enableRecoveryKey(),
              )
            }
          >
            {pending.kind === 'recovery' ? '恢复连接并撤销旧设备' : '启用恢复密钥'}
          </Button>
          {!pending.submitted && (
            <Button
              variant="quiet"
              disabled={busy}
              onPress={() => void act(() => controller.devices.cancelPending())}
            >
              放弃这次密钥准备
            </Button>
          )}
        </View>
      )}
      {account?.enabled && !pending && (
        <>
          <Hint>
            {account.recoveryUpdatedAt
              ? `恢复密钥已设置于 ${new Date(account.recoveryUpdatedAt).toLocaleString()}。准备新密钥后，须保存并确认才会替换旧密钥。`
              : '尚未设置恢复密钥。若所有设备丢失，仅有普通备份不能重新获得服务端访问权限。'}
          </Hint>
          <Button
            variant="secondary"
            disabled={busy}
            onPress={() => void act(() => controller.devices.prepareRecoveryKey())}
          >
            准备新的恢复密钥
          </Button>
        </>
      )}
      {account?.devices.map((device) => (
        <View
          key={device.id}
          testID="account-device"
          style={{ gap: 8, borderTopWidth: 1, borderColor: c.line, paddingTop: 12 }}
        >
          <Text style={{ color: c.ink }}>
            {device.label}
            {device.id === account.currentDeviceId ? ' · 当前设备' : ''}
            {device.revokedAt
              ? ' · 已撤销'
              : Date.parse(device.expiresAt) <= Date.now()
                ? ' · 已到期'
                : ' · 可访问'}
          </Text>
          <Hint>加入于 {new Date(device.createdAt).toLocaleDateString()}</Hint>
          {!device.revokedAt && device.id !== account.currentDeviceId && (
            <Button variant="quiet" disabled={busy} onPress={() => setRevoking(device.id)}>
              撤销这台设备
            </Button>
          )}
          {revoking === device.id && (
            <>
              <Hint>撤销后该设备无法继续访问服务端；离线副本不会被远程擦除，已发出的请求可能完成。</Hint>
              <Button
                variant="danger"
                busy={busy}
                onPress={() =>
                  void act(async () => {
                    await controller.devices.revoke(device.id);
                    setRevoking('');
                  })
                }
              >
                确认撤销该设备
              </Button>
              <Button variant="quiet" disabled={busy} onPress={() => setRevoking('')}>
                保留这台设备
              </Button>
            </>
          )}
        </View>
      ))}
      <Text style={{ color: c.muted, fontSize: 12 }} testID="account-connection-status">
        {authorizationLost
          ? '设备授权已失效，本机内容仍可阅读'
          : account?.enabled
            ? '已启用独立设备凭据'
            : '尚未连接已管理的私书空间'}
      </Text>
      <Hint>
        设备凭据有效期为 90
        天，可在到期前续期；到期后需另一台设备批准或使用恢复密钥。删除服务器数据、运营方备份和实际硬件恢复仍受各自边界约束。
      </Hint>
      {error && <Hint>{error}</Hint>}
    </View>
  );
}

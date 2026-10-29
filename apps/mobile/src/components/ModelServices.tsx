import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { ModelDisclosure } from '@life/core';
import type { BookController } from '@life/sync';
import { Button, Hint, usePalette } from '@life/ui';

const labels = { text: '文字', vision: '看图与画面检查', asr: '录音转写', image: '插画生成' };

export function ModelServices({
  disclosure,
  expanded = false,
}: {
  disclosure?: ModelDisclosure;
  expanded?: boolean;
}) {
  const c = usePalette();
  const [details, setDetails] = useState(expanded);
  useEffect(() => setDetails(expanded), [disclosure?.revision, expanded]);
  if (!disclosure) return <Hint>连接服务尚未提供模型服务说明，请更新服务后再授权。</Hint>;
  return (
    <View style={{ gap: 12, borderWidth: 1, borderColor: c.line, borderRadius: 8, padding: 14 }}>
      <Text style={{ color: c.ink, fontSize: 15 }}>模型服务与数据处理</Text>
      {disclosure.routes.map((route) => (
        <View key={route.role} style={{ gap: 6 }}>
          <Text selectable style={{ color: c.ink, fontSize: 13 }}>
            {labels[route.role]} · {route.model || '尚未配置'}
            {route.configured ? '' : ' · 未启用'}
          </Text>
          <Hint>
            {route.policy.name || '服务商未披露'} · {route.endpointOrigin || '端点尚未配置'}
          </Hint>
          {details && (
            <>
              <Hint>用途：{route.purpose}</Hint>
              <Hint>处理地区：{route.policy.region || '未披露，无法确认是否跨境处理。'}</Hint>
              <Hint>保留与训练：{route.policy.retention || '未披露，无法确认是否保留输入或用于训练。'}</Hint>
              <Hint>后续接收方：{route.policy.downstream || '未披露；网关可能继续转发给其他服务商。'}</Hint>
              {route.policy.privacyUrl && (
                <Text selectable style={{ color: c.muted, fontSize: 12 }}>
                  政策说明：{route.policy.privacyUrl}
                </Text>
              )}
            </>
          )}
        </View>
      ))}
      <Button variant="quiet" onPress={() => setDetails(!details)}>
        {details ? '收起处理说明' : '查看用途与保留说明'}
      </Button>
      {!details && <Hint>数据保留、训练用途及处理地区以展开的说明为准；缺失信息表示未知。</Hint>}
      {details && (
        <Hint>
          以上由连接服务声明，尚未独立核验。连接服务保存任务结果与已上传素材；删除请求会同步至该服务。已发送给模型的副本按供应商政策处理，本机删除不能保证撤回。
        </Hint>
      )}
    </View>
  );
}

export function ModelServiceSettings({
  controller,
  serviceUrl,
}: {
  controller: BookController;
  serviceUrl: string;
}) {
  const c = usePalette();
  const [disclosure, setDisclosure] = useState<ModelDisclosure>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setDisclosure(undefined);
    setError('');
    void controller
      .serverDisclosure(serviceUrl)
      .then((value) => {
        if (active) setDisclosure(value);
      })
      .catch(() => {
        if (active) setError('暂时无法读取模型服务说明。联网后可刷新；已有私书仍可阅读。');
      });
    return () => {
      active = false;
    };
  }, [controller, serviceUrl, refresh]);
  return (
    <View style={{ gap: 12 }}>
      <Hint>说明对应已保存的连接；更改服务地址并保存后会重新读取。</Hint>
      {disclosure ? (
        <ModelServices disclosure={disclosure} expanded />
      ) : error ? (
        <Hint>{error}</Hint>
      ) : (
        <ActivityIndicator color={c.green} />
      )}
      <Button variant="quiet" onPress={() => setRefresh((value) => value + 1)}>
        刷新模型服务说明
      </Button>
    </View>
  );
}

function redactText(value) {
  return String(value)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[链接]')
    .replace(/(?:学号|工号|登录账号为|用户名|密码|账号|password|username|studentId|token|cookie)\s*[：:=]?\s*[\w.@+%-]+/gi, '[已隐藏]')
    .replace(/\b[A-Za-z]?\d{6,}\b/g, '[已隐藏]');
}

function redactDebug(record) {
  return JSON.parse(JSON.stringify(record, (key, value) => {
    if (/^(?:pageUrl|imageUrl|url|username|studentId|password|token|cookie|authorization)$/i.test(key)) return undefined;
    if (typeof value === 'string' && /^(?:error|message|reason)$/i.test(key)) return redactText(value);
    return value;
  }));
}

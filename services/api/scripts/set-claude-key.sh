# Checks a Claude API key and stores it as ANTHROPIC_API_KEY on the production server.
# Run `source services/api/scripts/set-claude-key.sh <repository root>` so the key also stays in this terminal tab for local checks.
# The key is typed without echo and is never printed, written to a file or put in a command's arguments.
_malcha_set_claude_key() {
  local root key code body
  root="$1"
  body="$(mktemp)"
  printf '\nClaude API 키를 붙여 넣고 Enter를 누르세요. 화면에는 보이지 않아요: '
  IFS= read -rs key; printf '\n'
  key="$(printf '%s' "$key" | tr -d '[:space:]')"
  case "$key" in
    sk-ant-admin*) echo '관리자 키예요. 일반 API 키를 넣어 주세요.'; rm -f "$body"; return 1 ;;
    sk-ant-*) ;;
    *) echo 'Claude API 키는 sk-ant- 로 시작해요. 저장하지 않았어요.'; rm -f "$body"; return 1 ;;
  esac

  echo '키가 작동하는지 짧은 질문 하나로 확인하는 중이에요...'
  code="$(printf 'x-api-key: %s\n' "$key" | curl -sS -m 60 -o "$body" -w '%{http_code}' -H @- \
    -H 'anthropic-version: 2023-06-01' -H 'content-type: application/json' \
    -d '{"model":"claude-sonnet-5-6","max_tokens":200,"output_config":{"effort":"low"},"messages":[{"role":"user","content":"Reply with OK."}]}' \
    https://api.anthropic.com/v1/messages)"
  if [ "$code" != 200 ]; then
    if grep -q 'credit balance' "$body"; then
      echo '키는 맞지만 충전된 금액이 없어요. Claude Console의 Billing에서 충전한 뒤 다시 실행해 주세요. 저장하지 않았어요.'
    else
      echo "확인하지 못했어요 (HTTP $code). 저장하지 않았어요."
      python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("error",{}).get("message",""))' "$body" 2>/dev/null
    fi
    rm -f "$body"; return 1
  fi
  rm -f "$body"

  echo '작동해요. 운영 서버 설정에 저장하는 중이에요...'
  if printf '%s' "$key" | vercel env add ANTHROPIC_API_KEY production --force --yes --cwd "$root" --scope arche-bc72 >/dev/null 2>&1; then
    export ANTHROPIC_API_KEY="$key"
    echo '저장했어요. 이 탭은 닫지 말아 주세요. 이제 Claude에게 "넣었어"라고 말해 주세요.'
  else
    echo '운영 서버 설정에 저장하지 못했어요. Claude에게 알려 주세요.'; return 1
  fi
}
_malcha_set_claude_key "${1:-$PWD}"
unset -f _malcha_set_claude_key

# 배포

공개 패키지는 `packages/rp2040js`의 `@cp949/rp2040js`다. 이름을 정한 근거는 [ADR-0002](adr/0002-scoped-package-name.md)에 있다. workspace 루트와 데모는 `private`이다. CI 작업은 빌드와 검증을 실행한다.

## 변경 기록

changeset 작성 규칙은 [CONTRIBUTING.md의 변경 기록](../CONTRIBUTING.md#변경-기록)을 따른다. `pnpm changeset version`은 패키지 버전과 `CHANGELOG.md`를 적용한다.

`2.0.0`은 로컬에서 수동 게시했다. 다음 버전은 `pnpm changeset status`로 확인한다.

## 배포 전 검증

```sh
pnpm install --frozen-lockfile
pnpm clean
TURBO_FORCE=true pnpm verify
pnpm check:package
```

`pnpm --filter @cp949/rp2040js pack`은 빌드한 tarball을 만든다.

## 공개 레지스트리 배포

npm `@cp949` scope에 게시 권한이 있는 유지보수자가 배포한다. 패키지 게시, Git 태그, push를 각각 승인받는다.

- 계정 권한은 `npm whoami`로 확인한다. scope 이름은 npm 사용자 이름 또는 조직 이름과 같아야 한다.
- scope 패키지는 기본값이 비공개 게시다. `package.json`의 `publishConfig.access`가 `public`이라 공개로 게시된다. `check:package`가 이 값을 검사한다.

### 태그 배포

`.github/workflows/release.yml`이 `v*` 태그 push에서 배포한다. npm 토큰 없이 trusted publishing(OIDC)으로 인증하고 provenance를 함께 게시한다.

1. `dev`에서 `pnpm changeset version`으로 버전과 `CHANGELOG.md`를 만든 뒤 커밋한다.
2. `dev`를 `main`에 병합하고 push한다.
3. `main`의 그 커밋에 `v<버전>` 태그를 달고 push한다.

```sh
git tag v2.0.0 main
git push origin v2.0.0
```

워크플로는 다음 경우에 게시하지 않는다.

- 태그 커밋이 `main`에 없다.
- 태그 이름이 `v`와 `packages/rp2040js/package.json`의 `version`을 이은 값과 다르다.
- `pnpm verify`, `pnpm check:package` 중 하나가 실패한다.

trusted publisher는 npmjs.com의 `@cp949/rp2040js` 설정에 저장소 `cp949/rp2040js`와 워크플로 파일 `release.yml`로 등록한다. 워크플로 파일 이름을 바꾸면 등록도 바꾼다.

등록은 `npm trust github @cp949/rp2040js --file release.yml --repo cp949/rp2040js --allow-publish --yes --otp=<코드>`로 하고, `npm trust list @cp949/rp2040js`로 확인한다. 등록했고 `npm trust list`로 확인했다. 태그 배포는 아직 실행하지 않았다. `v2.0.0` 태그는 같은 버전이 이미 게시돼 있어 달지 않는다.

### 수동 배포

trusted publisher를 등록하기 전의 첫 게시는 로컬에서 한다(`2.0.0`이 이 방식이었다). 배포 전 검증을 마친 뒤 실행한다. 계정에 2단계 인증이 켜져 있으면 OTP를 입력한다.

pnpm은 작업 트리가 깨끗하고 브랜치가 `main`이어야 게시한다. 다른 untracked 파일이 있으면 `--no-git-checks`를 붙인다. 게시 대상은 `package.json`의 `files`가 정하므로 untracked 파일은 tarball에 들어가지 않는다.

```sh
pnpm --filter @cp949/rp2040js publish
```

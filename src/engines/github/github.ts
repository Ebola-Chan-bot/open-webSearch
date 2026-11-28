import axios from 'axios';
import { buildAxiosRequestOptions } from '../../utils/httpRequest.js';

const README_FILE_PATTERN = /^readme(?:\.(?:mdx?|markdown|txt))?$/i;

/**
 * GitHub README Fetcher - Extract repo info from URLs and fetch README content
 */

/**
 * Extract owner and repo name from GitHub URLs
 * Supports HTTPS, SSH, and URLs with query params/fragments
 * @param url GitHub repository URL
 * @returns {owner, repo} object or null if invalid
 */
function extractOwnerAndRepo(url: string): { owner: string; repo: string } | null {
    try {
        const trimmedUrl = url.trim();

        // Regex patterns for HTTPS and SSH URLs
        const patterns = [
            /(?:https?:\/\/)?(?:www\.)?github\.com\/([^\/\s]+)\/([^\/\s]+)/i,
            /git@github\.com:([^\/\s]+)\/([^\/\s]+)\.git/i
        ];

        for (const pattern of patterns) {
            const match = trimmedUrl.match(pattern);
            if (match) {
                const [, owner, rawRepo] = match;

                // Clean repo name: remove query params, fragments, .git suffix, paths
                const repo = rawRepo.replace(/(?:[?#].*$|\.git$|\/.*$)/g, '');
                if (owner && repo && owner.length > 0 && repo.length > 0) {
                    return { owner: owner.trim(), repo: repo.trim() };
                }
            }
        }

        return null;
    } catch (error) {
        console.warn('Failed to parse GitHub URL:', url, error);
        return null;
    }
}

async function findReadmeFiles(owner: string, repo: string): Promise<string[] | null> {
    const contentsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents`;

    try {
        const response = await axios.get(contentsUrl, {
            ...buildAxiosRequestOptions({
                headers: {
                    'User-Agent': 'GitHub-README-Fetcher/1.0',
                    'Accept': 'application/vnd.github+json'
                },
                trustedStaticHost: true,
                timeout: 10000,
                responseType: 'json',
                validateStatus: (status) => status === 200 || status === 404
            })
        });

        if (response.status === 404) {
            return [];
        }
        if (!Array.isArray(response.data)) {
            console.warn(`Invalid root contents for ${owner}/${repo}`);
            return null;
        }

        return response.data
            .filter((entry) => entry?.type === 'file' && typeof entry?.name === 'string' && README_FILE_PATTERN.test(entry.name))
            .map((entry) => entry.name)
            .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()) || left.localeCompare(right));
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Failed to list root contents for ${owner}/${repo}: ${message}`);
        return null;
    }
}

/**
 * Fetch README content from GitHub repository raw URLs
 * @param owner Repository owner (username or org)
 * @param repo Repository name
 * @returns README content string or null if failed
 */
async function fetchReadme(owner: string, repo: string): Promise<string | null> {
    if (!owner?.trim() || !repo?.trim()) {
        console.error('Invalid owner or repo name provided');
        return null;
    }

    const readmeFiles = await findReadmeFiles(owner, repo);
    if (readmeFiles === null) {
        return null;
    }
    let sawFetchFailure = false;

    for (const readmeFile of readmeFiles) {
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/HEAD/${encodeURIComponent(readmeFile)}`;

        try {
            console.error(`Fetching README from: ${rawUrl}`);

            const response = await axios.get(rawUrl, {
                ...buildAxiosRequestOptions({
                    headers: {
                        'User-Agent': 'GitHub-README-Fetcher/1.0'
                    },
                    // raw.githubusercontent.com 是代码固定生成的可信 host；禁用重定向并绕过通用 DNS 私网过滤，
                    // 避免部分网络把 GitHub raw 域名解析到 100.64.0.0/10 代理地址时误判为 SSRF。
                    trustedStaticHost: true,
                    timeout: 10000,
                    responseType: 'text',
                    validateStatus: (status) => status === 200 || status === 404
                })
            });

            if (response.status === 404) {
                continue;
            }

            if (typeof response.data === 'string' && response.data.trim()) {
                return response.data;
            }

            sawFetchFailure = true;
            console.warn(`Empty or invalid README content for ${owner}/${repo} at ${readmeFile}`);
        } catch (error: any) {
            const isTimeout = error?.code === 'ECONNABORTED';
            const status = typeof error?.response?.status === 'number' ? error.response.status : undefined;
            const message = error instanceof Error ? error.message : String(error);

            if (isTimeout) {
                console.error(`Timeout fetching README for ${owner}/${repo} at ${readmeFile}`);
            } else if (status !== undefined) {
                console.error(`Failed to fetch README for ${owner}/${repo} at ${readmeFile} (HTTP ${status}):`, message);
            } else {
                console.error(`Network error fetching README for ${owner}/${repo} at ${readmeFile}:`, message);
            }

            // Short-circuit on request failures that are unlikely to improve on later candidates.
            return null;
        }
    }

    if (sawFetchFailure) {
        console.warn(`Failed to fetch README for ${owner}/${repo}`);
    } else {
        console.warn(`README not found for ${owner}/${repo}`);
    }

    return null;
}

/**
 * Main function: parse URL and fetch README content
 * @param githubUrl GitHub repository URL
 * @returns README content or null if failed
 */
async function getReadmeFromUrl(githubUrl: string): Promise<string | null> {
    console.error(`\n--- Processing URL: ${githubUrl} ---`);

    if (!githubUrl?.trim()) {
        console.error('Invalid URL provided');
        return null;
    }

    const repoInfo = extractOwnerAndRepo(githubUrl);

    if (!repoInfo) {
        console.error(`Unable to extract owner and repo from URL: ${githubUrl}`);
        return null;
    }

    console.error(`✅ Extraction successful: ${repoInfo.owner}/${repoInfo.repo}`);

    const content = await fetchReadme(repoInfo.owner, repoInfo.repo);

    if (content) {
        console.error(`✅ README fetched successfully (${content.length} characters)`);
        return content;
    } else {
        console.warn(`❌ Failed to fetch README for ${repoInfo.owner}/${repoInfo.repo}`);
        return null;
    }
}

/**
 * Fetch README content from GitHub repository
 * @param githubUrl GitHub repository URL (supports HTTPS, SSH, with params)
 * @returns README content string or null if failed
 */
export async function fetchGithubReadme(githubUrl: string): Promise<string | null> {
    return getReadmeFromUrl(githubUrl);
}

/**
 * AI-CONTEXT:
 * Purpose: Full rich text editor and content management system for posts.
 * IMMUTABLE CHANGE HISTORY:
 * - EDITED: Migrated from react-router-dom to next/navigation.
 * - EDITED: Replaced `editorRef.current.getContents(true)` with `editorRef.current.getHTML()` to fix publishing crash with Tiptap.
 * - EDITED (Phase 7 - Cloudflare UI Overhaul):
 * • Redesigned the container to implement a "Zen-mode" canvas layout.
 * • Stripped heavy panel borders, drop-shadows, and bright colors.
 * • Implemented high-density monochromatic sidebar (`w-1/4`, `text-[11px]`) for meta controls.
 * - EDITED (Phase 8 - Video Infrastructure Frontend):
 * • Integrated `VideoPanel` component to support Enterprise HLS video uploads.
 * • Added dedicated `videoInputRef` and FormData appending logic to pass `.mp4`/`.mov` files to the backend transcoder queue.
 * 
 * - EDITED (Phase 4 - Zen Mode UI & Video Payload State Lifting):
 * • Refactored the 7 static configuration panels into collapsible Headless UI-style accordions to reduce visual noise.
 * • Scaled grid to strict 75/25 split and removed nested scrollbars to optimize canvas space.
 * • Added `onVideoFileSelect={setVideoFile}` to `EditorForm` to capture the raw binary from the Tiptap toolbar and sync it with the master `FormData` payload.
 *
 * - EDITED (Phase 5 - Incident 109 CMS Blob Leak Resolution):
 * • Intercepted `handleSubmit` to isolate and resolve the `blob:` URL database leak.
 * • Why: Tiptap preview injected local ephemeral `blob:https://...` URLs. Previously, `getHTML()` extracted this raw local string and persisted it to the backend, breaking public playback. The submit flow now detects local blobs, uploads the raw video binary to the server first, awaits the canonical MinIO/CDN URL, executes a Regex replacement on the HTML string, and only then submits the sanitized payload.
 *
 * - EDITED (Phase 5 - Incident 118 Cover vs In-Content Video Decoupling & Absolute Path Enforcement):
 * • Decoupled `coverVideoFile` (for Cover Media) from `inContentVideoFile` (for Tiptap Canvas) into completely independent state models.
 * • Guaranteed that uploaded in-content video URLs are always formatted as normalized absolute paths (`/api/v1/uploads/...`) during `.replace()`, eradicating relative route traversal (`[object%20Object]`).
 * • Enforced `coverVideoFile instanceof File` checks before appending to `FormData` to ensure strict compatibility with Spring Boot's `@RequestPart MultipartFile`.
 *
 * - EDITED (Phase 12.1 - In-Content Video Upload & Auto-Cover Sync):
 * • Defensively extract serverVideoUrl from uploadFile response across all data wrapper shapes.
 * • Auto-sync inContentVideoFile to coverVideoFile and coverVideoPreview if no cover media exists.
 * • Auto-append coverImageUrl to formData on submit if no cover image was provided, guaranteeing video card thumbnails.
 *
 * - EDITED (Phase 12.2 - Auth Gated Fetch & Safe Post ID Check):
 * • Gated initial data fetching on !authLoading && isAuthenticated.
 * • Cleaned post id evaluation so /dashboard/blog/new initializes cleanly in new post mode without fetching getPost(undefined).
 * • Hardened coverImageUrl and thumbnails against [object Object] serialization.
 *
 * - EDITED (Batch 2C - P2.9, VULN-30):
 * • Updated upload preview URL construction: `${API_URL}/api/uploads/...` → `${API_URL}/api/v1/uploads/...`
 *   (the `/v1` prefix was missing on editor upload preview URLs, breaking the new `/api/v1/uploads/**` resource handler).
 * • Preserved backward-compatible stripping: the `.pathname.replace(/\/api\/(v1\/)?uploads\//, '')` regexes
 *   accept BOTH the new `/api/v1/uploads/` and legacy `/api/uploads/` prefixes for posts uploaded before the fix.
 *
 * - DO-NOT-DELETE RULE (ABSOLUTE):
 * This IMMUTABLE CHANGE HISTORY section acts as the institutional memory for future AI sessions.
 * It must never be deleted, truncated, rewritten, or regenerated. Future AI must append only.
 * - EDITED (Batch 3 - Sidebar/Navbar Overlap & Responsive Canvas Fix):
 * • Removed duplicate negative horizontal/vertical margins and fixed-screen overflow clipping on outer container (now `min-h-[calc(100vh-92px)] lg:h-[calc(100vh-92px)] lg:overflow-hidden w-full min-w-0`) so Meta & Routing Title/Slug never clips behind DashboardLayout `<aside>` or Navbar.
 * • Widened desktop Meta sidebar (`w-full lg:w-[320px] xl:w-[360px] flex-shrink-0`) and removed `md:w-1/4`, undefined `custom-scrollbar`, and `style={{ maxHeight: '100vh' }}`; updated canvas to `flex-1 min-w-0 lg:overflow-y-auto p-3 sm:p-6 lg:p-8`.
 */
"use client";
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useAuth } from '../context/AuthContext';
import { getPost, createPost, updatePost, uploadFile, getCategories, addCategory, API_URL, createDraft, updateDraft } from '../apiConfig';

import { canvasToBlob } from '../utils/editorUtils';
import CropModal from '../components/BlogEditor/modals/CropModal';
import LockChoiceModal from '../components/BlogEditor/modals/LockChoiceModal';
import AddFromPostModal from '../components/BlogEditor/modals/AddFromPostModal';
import MetaPanel from '../components/BlogEditor/MetaPanel';
import SeoPanel from '../components/BlogEditor/SeoPanel';
import CategoryPanel from '../components/BlogEditor/CategoryPanel';
import PlacementPanel from '../components/BlogEditor/PlacementPanel';
import ThumbnailPanel from '../components/BlogEditor/thumbnail/ThumbnailPanel';
import CoverImagePanel from '../components/BlogEditor/CoverImagePanel';
import VideoPanel from '../components/BlogEditor/VideoPanel';
import PublishPanel from '../components/BlogEditor/PublishPanel';
import EditorForm from '../components/BlogEditor/EditorForm';
import { FaCheck, FaExclamationTriangle, FaPenNib } from 'react-icons/fa';

// --- Accordion Wrapper Component ---
const SidebarAccordion = ({ title, defaultOpen = false, children }) => {
    const [isOpen, setIsOpen] = useState(defaultOpen);
    return (
        <div className="border-b border-slate-200 bg-white">
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                className="w-full flex justify-between items-center py-3 px-5 hover:bg-slate-50 transition-colors focus:outline-none"
            >
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">{title}</span>
                <span className="text-slate-400 text-[10px]">{isOpen ? '▼' : '▶'}</span>
            </button>
            {isOpen && <div className="px-5 pb-5 pt-2">{children}</div>}
        </div>
    );
};

const BlogEditorPage = () => {
    const params = useParams();
    const id = params?.id;
    const router = useRouter();
    const { isAuthenticated, loading: authLoading } = useAuth();

    const [postId, setPostId] = useState(null);
    const [version, setVersion] = useState(null);
    const [saveStatus, setSaveStatus] = useState('Idle');
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [selectedCategory, setSelectedCategory] = useState(null);
    const [isFeatured, setIsFeatured] = useState(false);
    const [tags, setTags] = useState([]);
    const [error, setError] = useState('');
    const [allCategories, setAllCategories] = useState([]);
    const [showNewCategoryInput, setShowNewCategoryInput] = useState(false);
    const [newCategoryName, setNewCategoryName] = useState('');
    const [modalState, setModalState] = useState({ isOpen: false, type: null, src: '', aspect: undefined });
    const [scheduledTime, setScheduledTime] = useState('');
    const [customSnippet, setCustomSnippet] = useState('');
    const [metaDescription, setMetaDescription] = useState('');
    const [keywords, setKeywords] = useState('');
    const [seoTitle, setSeoTitle] = useState('');
    const [canonicalUrl, setCanonicalUrl] = useState('');
    const [focusKeyword, setFocusKeyword] = useState('');
    const [coverImageAltText, setCoverImageAltText] = useState('');

    // Decoupled Video States
    const [coverVideoFile, setCoverVideoFile] = useState(null);
    const [coverVideoPreview, setCoverVideoPreview] = useState('');
    const [inContentVideoFile, setInContentVideoFile] = useState(null);

    const [thumbnailMode, setThumbnailMode] = useState('single');
    const [storyThumbnails, setStoryThumbnails] = useState([]);
    const [thumbnailOrientation, setThumbnailOrientation] = useState(null);
    const [lockedAspectRatio, setLockedAspectRatio] = useState(null);
    const [isAddFromPostModalOpen, setAddFromPostModalOpen] = useState(false);
    const [postImagesForSelection, setPostImagesForSelection] = useState([]);
    const [thumbPreview, setThumbPreview] = useState('');
    const [finalThumbFile, setFinalThumbFile] = useState(null);
    const [coverPreview, setCoverPreview] = useState('');
    const [finalCoverFile, setFinalCoverFile] = useState(null);
    const [sunEditorUploadHandler, setSunEditorUploadHandler] = useState(null);
    const [thumbnailAltText, setThumbnailAltText] = useState('');
    const [isLockChoiceModalOpen, setLockChoiceModalOpen] = useState(false);
    const [pendingCrop, setPendingCrop] = useState(null);
    const [displaySection, setDisplaySection] = useState('STANDARD');
    const [postUserFriendlySlug, setPostUserFriendlySlug] = useState('');

    const editorRef = useRef(null);
    const fileInputRef = useRef(null);
    const videoInputRef = useRef(null);
    const isContentLoaded = useRef(false);
    const autoSaveTimer = useRef(null);

    useEffect(() => {
        if (authLoading || !isAuthenticated) return;
        const fetchInitialData = async () => {
            try {
                const categoriesRes = await getCategories();
                if (Array.isArray(categoriesRes?.data)) setAllCategories(categoriesRes.data);

                const cleanId = id && id !== 'undefined' ? id : null;
                if (cleanId) {
                    const postRes = await getPost(cleanId);
                    const post = postRes?.data;
                    if (!post) return;
                    setPostId(post.id);
                    setVersion(post.version);
                    setTitle(post.title || '');
                    setContent(post.content || '');

                    if (post.category && categoriesRes?.data) {
                        const currentCategory = categoriesRes.data.find(c => c.name === post.category.name);
                        setSelectedCategory(currentCategory || null);
                    }

                    setTags(post.tags || []);
                    setIsFeatured(post.featured || false);
                    setCustomSnippet(post.customSnippet || '');
                    setMetaDescription(post.metaDescription || '');
                    setKeywords(post.keywords || '');
                    setSeoTitle(post.seoTitle || '');
                    setCanonicalUrl(post.canonicalUrl || '');
                    setFocusKeyword(post.focusKeyword || '');
                    setDisplaySection(post.displaySection || 'STANDARD');
                    setCoverImageAltText(post.coverImageAltText || '');
                    setPostUserFriendlySlug(post.userFriendlySlug || '');

                    if (post.thumbnails && post.thumbnails.length > 0) {
                        setThumbnailMode('story');
                        const orientation = post.thumbnailOrientation || 'landscape';
                        setThumbnailOrientation(orientation);
                        setLockedAspectRatio(orientation === 'landscape' ? 16 / 9 : 4 / 5);
                        const loadedThumbnails = post.thumbnails.map(thumb => ({
                            id: thumb.id,
                            preview: `${API_URL}/api/v1/uploads/${thumb.imageUrl}-small.webp`,
                            altText: thumb.altText || '',
                            source: 'existing',
                            url: thumb.imageUrl,
                            file: null
                        })).sort((a, b) => a.displayOrder - b.displayOrder);
                        setStoryThumbnails(loadedThumbnails);
                    }

                    if (post.coverImageUrl && typeof post.coverImageUrl === 'string' && !post.coverImageUrl.includes('[object Object]')) {
                        const rawCover = post.coverImageUrl;
                        if (rawCover.endsWith('.mp4') || rawCover.endsWith('.m3u8') || rawCover.includes('/raw/') || rawCover.includes('/hls/')) {
                            setCoverVideoPreview(rawCover.startsWith('http') || rawCover.startsWith('/') ? rawCover : `${API_URL}/${rawCover.replace(/^\/+/, '')}`);
                        } else {
                            setCoverPreview(`${API_URL}/api/v1/uploads/${rawCover}.webp`);
                        }
                    }

                    if (post.scheduledTime) setScheduledTime(new Date(post.scheduledTime).toISOString().slice(0, 16));
                } else {
                    if (categoriesRes?.data?.length > 0) setSelectedCategory(categoriesRes.data[0]);
                }
            } catch (err) {
                setError('Failed to load initial data.');
                console.error(err);
            }
        };
        fetchInitialData();
    }, [id, authLoading, isAuthenticated]);

    const handleAutoSave = useCallback(async () => {
        if (!title.trim() && !content.trim()) return;
        setSaveStatus('Saving...');
        try {
            const editorContent = editorRef.current && typeof editorRef.current.getHTML === 'function'
                ? editorRef.current.getHTML()
                : content;

            const draftData = { title, content: editorContent, customSnippet, metaDescription, keywords, version };
            if (postId) {
                const res = await updateDraft(postId, draftData);
                if (res.data && res.data.version) setVersion(res.data.version);
            } else {
                const response = await createDraft(draftData);
                setPostId(response.data.id);
                if (response.data.version) setVersion(response.data.version);
                router.replace(`/dashboard/blog/edit/${response.data.userFriendlySlug}/${response.data.id}`);
            }
            setSaveStatus('Saved');
        } catch (err) {
            setSaveStatus('Error');
            if (err.response && err.response.status === 409) {
                setError("Conflict detected. Please refresh the page.");
            }
        }
    }, [title, content, customSnippet, metaDescription, keywords, postId, router, version]);

    useEffect(() => {
        if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = setTimeout(() => handleAutoSave(), 2000);
        return () => clearTimeout(autoSaveTimer.current);
    }, [title, content, customSnippet, metaDescription, keywords, handleAutoSave]);

    const onSelectFile = (e, type, aspect) => {
        if (e.target.files && e.target.files.length > 0) {
            const reader = new FileReader();
            reader.addEventListener('load', () => setModalState({ isOpen: true, type, src: reader.result?.toString() || '', aspect }));
            reader.readAsDataURL(e.target.files[0]);
        }
        e.target.value = null;
    };

    const handleCoverVideoFileChange = (e) => {
        if (e.target.files && e.target.files.length > 0) {
            const file = e.target.files[0];
            setCoverVideoFile(file);
            setCoverVideoPreview(URL.createObjectURL(file));
        }
        e.target.value = null;
    };

    const handleRemoveCoverVideo = () => {
        setCoverVideoFile(null);
        setCoverVideoPreview('');
    };

    const handleImageUploadBefore = (files, info, uploadHandler) => {
        const file = files[0];
        if (!file) return;
        setSunEditorUploadHandler(() => uploadHandler);
        const reader = new FileReader();
        reader.addEventListener('load', () => setModalState({ isOpen: true, type: 'suneditor', src: reader.result?.toString() || '' }));
        reader.readAsDataURL(file);
        return false;
    };

    const handleLockChoice = (choice) => {
        const orientation = choice;
        const aspect = orientation === 'landscape' ? 16 / 9 : 4 / 5;
        setThumbnailOrientation(orientation);
        setLockedAspectRatio(aspect);
        if (pendingCrop) addCroppedImageToStory(pendingCrop.canvas);
        setLockChoiceModalOpen(false);
        setPendingCrop(null);
    }

    const addCroppedImageToStory = async (canvas) => {
        const croppedBlob = await canvasToBlob(canvas);
        const finalFile = new File([croppedBlob], `thumbnail-${Date.now()}.png`, { type: 'image/png' });
        const previewUrl = URL.createObjectURL(finalFile);
        const newThumbnail = { id: `new-${Date.now()}`, preview: previewUrl, altText: '', source: 'new', file: finalFile };
        setStoryThumbnails(prev => [...prev, newThumbnail]);
    }

    const handleCropSave = async (canvas, cropDetails) => {
        setModalState({ isOpen: false, type: null, src: '', aspect: undefined });
        if (modalState.type === 'story-thumbnail') {
            if (!thumbnailOrientation) {
                const { width, height } = cropDetails;
                const aspect = width / height;
                const isSquare = aspect > 0.95 && aspect < 1.05;
                if (isSquare) {
                    setPendingCrop({ canvas });
                    setLockChoiceModalOpen(true);
                    return;
                } else {
                    const orientation = width > height ? 'landscape' : 'portrait';
                    setThumbnailOrientation(orientation);
                    setLockedAspectRatio(aspect);
                    addCroppedImageToStory(canvas);
                }
            } else {
                addCroppedImageToStory(canvas);
            }
        } else {
            const croppedBlob = await canvasToBlob(canvas);
            const finalFile = new File([croppedBlob], "image.png", { type: 'image/png' });
            const previewUrl = URL.createObjectURL(finalFile);

            if (modalState.type === 'single-thumbnail') {
                setFinalThumbFile(finalFile);
                setThumbPreview(previewUrl);
            } else if (modalState.type === 'cover') {
                setFinalCoverFile(finalFile);
                setCoverPreview(previewUrl);
            } else if (modalState.type === 'suneditor' && sunEditorUploadHandler) {
                const formData = new FormData();
                formData.append('file', finalFile, 'image.png');
                uploadFile(formData).then(res => sunEditorUploadHandler(res.data)).catch(err => {
                    alert("Image upload failed in editor.");
                    sunEditorUploadHandler();
                });
            }
        }
    };

    const handleAddNewCategory = async () => {
        if (!newCategoryName) return;
        const isDuplicate = allCategories.some(c => c.name.toLowerCase() === newCategoryName.toLowerCase());
        if (isDuplicate) return alert('Category name cannot be a duplicate.');
        try {
            const response = await addCategory({ name: newCategoryName });
            setAllCategories([...allCategories, response.data]);
            setSelectedCategory(response.data);
            setNewCategoryName('');
            setShowNewCategoryInput(false);
        } catch (err) {
            setError('Failed to add new category.');
            console.error(err);
        }
    };

    const handleAddFromPostClick = () => {
        if (!editorRef.current || typeof editorRef.current.getHTML !== 'function') return;
        const editorContent = editorRef.current.getHTML();
        const parser = new DOMParser();
        const doc = parser.parseFromString(editorContent, 'text/html');
        const images = Array.from(doc.querySelectorAll('img')).map(img => img.src);
        setPostImagesForSelection(images);
        setAddFromPostModalOpen(true);
    };

    const handleSelectFromPost = (selectedUrls) => {
        const newThumbnails = selectedUrls.map((url) => ({
            id: `existing-${url}-${Date.now()}`,
            preview: url,
            altText: '',
            source: 'existing',
            file: null,
            url: new URL(url).pathname.replace(/\/api\/(v1\/)?uploads\//, ''),
        }));
        setStoryThumbnails([...storyThumbnails, ...newThumbnails]);
        setAddFromPostModalOpen(false);
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        if (!editorRef.current || typeof editorRef.current.getHTML !== 'function') return setError("Editor is not yet available.");
        if (!selectedCategory) return setError("Please select a category.");

        setSaveStatus('Saving...');
        let finalContent = editorRef.current.getHTML();
        let inContentUploadedVideoUrl = '';

        // --- CMS IN-CONTENT BLOB INGESTION FLAW INTERCEPT ---
        // If an in-content video file exists in state AND the raw HTML contains an ephemeral blob URL
        if (inContentVideoFile && inContentVideoFile instanceof File && finalContent.includes('blob:')) {
            try {
                // 1. Isolate and upload the video binary first
                const videoFormData = new FormData();
                videoFormData.append('file', inContentVideoFile);

                const uploadRes = await uploadFile(videoFormData);
                const rawData = uploadRes?.data ?? uploadRes;
                const rawUrl = typeof rawData === 'string'
                    ? rawData
                    : (rawData?.url || rawData?.videoUrl || rawData?.fileUrl || rawData?.path || '');
                // Enforce normalized absolute URL (e.g. /api/v1/uploads/raw/...) to prevent relative route traversal
                const serverVideoUrl = typeof rawUrl === 'string' && rawUrl && !rawUrl.includes('[object Object]')
                    ? (rawUrl.startsWith('http') || rawUrl.startsWith('/') ? rawUrl : `/api/v1/uploads/${rawUrl.replace(/^\/?(api\/v1\/uploads\/|uploads\/)?/, '')}`)
                    : '';

                // 2. Sanitize the HTML: Search and destroy the local blob string
                if (serverVideoUrl) {
                    finalContent = finalContent.replace(/src="blob:[^"]+"/g, `src="${serverVideoUrl}"`);
                    inContentUploadedVideoUrl = serverVideoUrl;
                }
            } catch (uploadErr) {
                console.error("In-content video upload failed", uploadErr);
                setError("Failed to upload the in-content video. Please try again.");
                setSaveStatus('Error');
                return; // Halt submission if the video fails to upload
            }
        }

        const formData = new FormData();
        if (inContentUploadedVideoUrl && !finalCoverFile && !coverVideoFile && !coverPreview) {
            formData.append('coverImageUrl', inContentUploadedVideoUrl);
        }
        formData.append('title', title);
        formData.append('content', finalContent);

        if (version !== null && version !== undefined) formData.append('version', version);
        formData.append('category', selectedCategory.name);
        formData.append('featured', isFeatured);
        formData.append('customSnippet', customSnippet);
        formData.append('metaDescription', metaDescription);
        formData.append('keywords', keywords);
        formData.append('seoTitle', seoTitle);
        formData.append('canonicalUrl', canonicalUrl);
        formData.append('focusKeyword', focusKeyword);
        formData.append('displaySection', displaySection);
        formData.append('coverImageAltText', coverImageAltText);
        formData.append('userFriendlySlug', postUserFriendlySlug);

        tags.forEach(tag => formData.append('tags', tag));
        if (scheduledTime) formData.append('scheduledTime', new Date(scheduledTime).toISOString());

        if (finalCoverFile) formData.append('coverImage', finalCoverFile);

        // Append Cover Video to backend @RequestPart MultipartFile if selected
        if (coverVideoFile && coverVideoFile instanceof File) {
            formData.append('videoFile', coverVideoFile);
        }

        if (thumbnailMode === 'story') {
            formData.append('thumbnailOrientation', thumbnailOrientation);
            const metadata = storyThumbnails.map((thumb, index) => ({
                source: thumb.source, fileName: thumb.source === 'new' ? thumb.file.name : null,
                url: thumb.source === 'existing' ? thumb.url : null, altText: thumb.altText, displayOrder: index
            }));
            formData.append('thumbnailMetadata', JSON.stringify(metadata));
            storyThumbnails.forEach(thumb => { if (thumb.source === 'new') formData.append('newThumbnails', thumb.file); });
        } else {
            if (finalThumbFile) {
                const metadata = [{ source: 'new', fileName: 'thumbnail.png', altText: thumbnailAltText, displayOrder: 0 }];
                formData.append('thumbnailMetadata', JSON.stringify(metadata));
                formData.append('newThumbnails', finalThumbFile, 'thumbnail.png');
            } else if (thumbPreview) {
                const url = new URL(thumbPreview).pathname.replace(/\/api\/(v1\/)?uploads\//, '').replace('-small.webp', '');
                const metadata = [{ source: 'existing', url: url, altText: thumbnailAltText, displayOrder: 0 }];
                formData.append('thumbnailMetadata', JSON.stringify(metadata));
            } else {
                formData.append('thumbnailMetadata', JSON.stringify([]));
            }
        }

        try {
            if (postId) await updatePost(postId, formData);
            else await createPost(formData);
            router.push('/dashboard/manage-posts');
        } catch (err) {
            setSaveStatus('Error');
            if (err.response && err.response.status === 409) {
                if (window.confirm("CONFLICT DETECTED!\n\nSomeone else has updated this post. Click OK to reload (lose changes).")) window.location.reload();
                else setError("CRITICAL: Version conflict. Please back up your text manually.");
            } else {
                setError('Failed to save the post. Check console for details.');
            }
        }
    };

    return (
        <div className="flex flex-col min-h-[calc(100vh-92px)] lg:h-[calc(100vh-92px)] lg:overflow-hidden bg-slate-100 text-slate-900 font-sans w-full min-w-0">
            <input type="file" id="file-upload" name="file-upload" ref={fileInputRef} className="hidden" accept="image/*" />
            <input type="file" id="video-upload" name="video-upload" ref={videoInputRef} className="hidden" accept="video/mp4,video/quicktime,video/webm" onChange={handleCoverVideoFileChange} />

            <AddFromPostModal images={postImagesForSelection} isOpen={isAddFromPostModalOpen} onClose={() => setAddFromPostModalOpen(false)} onSelect={handleSelectFromPost} />
            {modalState.isOpen && <CropModal src={modalState.src} type={modalState.type} onClose={() => setModalState({ isOpen: false, type: null, src: '', aspect: undefined })} onSave={handleCropSave} aspect={modalState.aspect} />}
            <LockChoiceModal isOpen={isLockChoiceModalOpen} onChoice={handleLockChoice} />

            <div className="flex flex-col lg:flex-row flex-1 min-w-0 lg:overflow-hidden">

                {/* Meta Configuration Sidebar (25%) */}
                <div className="w-full lg:w-[320px] xl:w-[360px] flex-shrink-0 bg-slate-50 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col lg:overflow-y-auto shadow-sm z-10">
                    <div className="sticky top-0 bg-slate-50/95 backdrop-blur z-20 px-5 py-4 border-b border-slate-200 flex justify-between items-center shadow-sm">
                        <div className="flex items-center text-xs font-bold uppercase tracking-wider text-slate-700">
                            <FaPenNib className="text-slate-400 mr-2" />
                            {postId ? 'Update Post' : 'New Post'}
                        </div>
                        <div className="text-[10px] font-bold uppercase tracking-wider">
                            {saveStatus === 'Saving...' && <span className="text-slate-400 animate-pulse">Saving...</span>}
                            {saveStatus === 'Saved' && <span className="text-emerald-600 flex items-center"><FaCheck className="mr-1" /> Saved</span>}
                            {saveStatus === 'Error' && <span className="text-red-500 flex items-center"><FaExclamationTriangle className="mr-1" /> Error</span>}
                        </div>
                    </div>

                    {error && <div className="mx-5 mt-4 p-2 bg-red-50 border-l-2 border-red-500 text-xs text-red-700">{error}</div>}

                    <form id="blog-editor-form" onSubmit={handleSubmit} className="flex flex-col flex-grow bg-slate-100">
                        <SidebarAccordion title="Meta & Routing" defaultOpen={true}>
                            <MetaPanel title={title} onTitleChange={setTitle} userFriendlySlug={postUserFriendlySlug} onUserFriendlySlugChange={setPostUserFriendlySlug} />
                        </SidebarAccordion>

                        <SidebarAccordion title="Category & Layout" defaultOpen={false}>
                            <CategoryPanel selectedCategory={selectedCategory} onCategoryChange={setSelectedCategory} allCategories={allCategories} showNewCategoryInput={showNewCategoryInput} onShowNewCategoryToggle={() => setShowNewCategoryInput(!showNewCategoryInput)} newCategoryName={newCategoryName} onNewCategoryNameChange={setNewCategoryName} onAddNewCategory={handleAddNewCategory} />
                            <div className="mt-4 pt-4 border-t border-slate-100">
                                <PlacementPanel displaySection={displaySection} onDisplaySectionChange={setDisplaySection} tags={tags} onTagsChange={setTags} />
                            </div>
                        </SidebarAccordion>

                        <SidebarAccordion title="Media: Thumbnails" defaultOpen={false}>
                            <ThumbnailPanel thumbnailMode={thumbnailMode} onThumbnailModeChange={setThumbnailMode} thumbPreview={thumbPreview} thumbnailAltText={thumbnailAltText} onThumbnailAltTextChange={setThumbnailAltText} onUploadSingleClick={() => { fileInputRef.current.multiple = false; fileInputRef.current.onchange = (ev) => onSelectFile(ev, 'single-thumbnail'); fileInputRef.current.click(); }} storyThumbnails={storyThumbnails} setStoryThumbnails={setStoryThumbnails} onAddFromPostClick={handleAddFromPostClick} onUploadStoryClick={() => { fileInputRef.current.multiple = false; fileInputRef.current.onchange = (ev) => onSelectFile(ev, 'story-thumbnail', lockedAspectRatio); fileInputRef.current.click(); }} />
                        </SidebarAccordion>

                        <SidebarAccordion title="Media: Cover & Video" defaultOpen={false}>
                            <CoverImagePanel coverPreview={coverPreview} coverImageAltText={coverImageAltText} onCoverImageAltTextChange={setCoverImageAltText} onUploadCoverClick={() => { fileInputRef.current.multiple = false; fileInputRef.current.onchange = (e) => onSelectFile(e, 'cover'); fileInputRef.current.click(); }} />
                            <div className="mt-4 pt-4 border-t border-slate-100">
                                <VideoPanel
                                    videoPreview={coverVideoPreview}
                                    onUploadVideoClick={() => videoInputRef.current?.click()}
                                    onRemoveVideo={handleRemoveCoverVideo}
                                    onSetAsCoverVideo={() => {
                                        if (coverVideoFile) {
                                            // Active cover video preview locked
                                        }
                                    }}
                                />
                            </div>
                        </SidebarAccordion>

                        <SidebarAccordion title="SEO & Intelligence" defaultOpen={false}>
                            <SeoPanel title={title} keywords={keywords} onKeywordsChange={setKeywords} metaDescription={metaDescription} onMetaDescriptionChange={setMetaDescription} customSnippet={customSnippet} onCustomSnippetChange={setCustomSnippet} seoTitle={seoTitle} onSeoTitleChange={setSeoTitle} canonicalUrl={canonicalUrl} onCanonicalUrlChange={setCanonicalUrl} focusKeyword={focusKeyword} onFocusKeywordChange={setFocusKeyword} />
                        </SidebarAccordion>

                        <SidebarAccordion title="Publish Settings" defaultOpen={true}>
                            <PublishPanel scheduledTime={scheduledTime} onScheduledTimeChange={setScheduledTime} isFeatured={isFeatured} onIsFeaturedChange={setIsFeatured} isUpdating={!!postId} />
                        </SidebarAccordion>
                    </form>
                </div>

                {/* Zen-Mode Rich Text Editor Canvas (75%) */}
                <div className="flex-1 min-w-0 bg-slate-200/50 flex flex-col relative lg:overflow-y-auto p-3 sm:p-6 lg:p-8">
                    <div className="w-full max-w-5xl mx-auto h-full min-h-[700px] flex flex-col shadow-sm rounded-lg border border-slate-200 bg-white">
                        <EditorForm
                            content={content}
                            setContent={setContent}
                            editorRef={editorRef}
                            handleAutoSave={handleAutoSave}
                            onImageUploadBefore={handleImageUploadBefore}
                            onLoad={() => { if (editorRef.current && content && !isContentLoaded.current) isContentLoaded.current = true; }}
                            onVideoFileSelect={(file) => {
                                setInContentVideoFile(file);
                                if (!coverVideoFile && !coverPreview && !coverVideoPreview) {
                                    setCoverVideoFile(file);
                                    setCoverVideoPreview(URL.createObjectURL(file));
                                }
                            }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
};

export default BlogEditorPage;